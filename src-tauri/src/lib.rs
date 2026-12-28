mod audio_capture;
mod autostart;
mod dialogs;
mod notify;
mod overlay_geometry;
mod paths;
mod selection;
mod sidecar;
mod tray;
mod vram;

use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use sidecar::{BackendInfo, BackendState};
use vram::VramStatus;

static EXITING: AtomicBool = AtomicBool::new(false);

pub fn shutdown_and_exit(app: &tauri::AppHandle) {
    EXITING.store(true, Ordering::SeqCst);
    // Guarantee process exit even if WebView2 or COM teardown stalls.
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_millis(1500));
        std::process::exit(0);
    });
    audio_capture::stop_live_captions().ok();
    app.state::<BackendState>().shutdown();
    let _ = app.remove_tray_by_id(tray::TRAY_ID);
    if let Some(win) = app.get_webview_window("overlay") {
        let _ = win.destroy();
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.destroy();
    }
    app.exit(0);
}

#[tauri::command]
fn hide_main_window(app: tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.hide();
    }
}

#[tauri::command]
async fn quit_app(app: tauri::AppHandle) {
    drop(tauri::async_runtime::spawn_blocking(move || shutdown_and_exit(&app)));
}

#[tauri::command]
fn get_vram_status() -> VramStatus {
    vram::query_vram()
}

#[tauri::command]
fn get_backend_info(state: State<BackendState>) -> BackendInfo {
    state.info()
}

#[tauri::command]
async fn retry_backend_start(app: tauri::AppHandle) -> Result<BackendInfo, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<BackendState>().start())
        .await
        .map_err(|error| error.to_string())?
}

const OVERLAY_W: f64 = 620.0;
const OVERLAY_H: f64 = 128.0;
const OVERLAY_MARGIN: f64 = 24.0;

/// Physical-pixel placement. Logical→physical via the wrong monitor DPI was parking
/// the overlay on the primary display when the target window lived elsewhere.
fn resolve_overlay_placement_physical(
    app: &tauri::AppHandle,
    #[cfg_attr(not(windows), allow(unused_variables))] hwnd: Option<i64>,
) -> (i32, i32) {
    #[cfg(windows)]
    {
        if let Some(hwnd_raw) = hwnd.filter(|h| *h != 0) {
            if let Some(pos) = windows_overlay_physical(hwnd_raw) {
                return pos;
            }
        }
    }

    let mon = app
        .cursor_position()
        .ok()
        .and_then(|pos| {
            app.available_monitors().ok().into_iter().flatten().find(|m| {
                let mp = m.position();
                let size = m.size();
                pos.x >= mp.x as f64
                    && pos.x < (mp.x as f64 + size.width as f64)
                    && pos.y >= mp.y as f64
                    && pos.y < (mp.y as f64 + size.height as f64)
            })
        })
        .or_else(|| app.primary_monitor().ok().flatten());

    let scale = mon.as_ref().map(|m| m.scale_factor()).unwrap_or(1.0);
    let work = mon
        .as_ref()
        .map(|m| {
            let pos = m.position();
            let size = m.size();
            overlay_geometry::RectF {
                x: pos.x as f64,
                y: pos.y as f64,
                width: size.width as f64,
                height: size.height as f64,
            }
        })
        .unwrap_or(overlay_geometry::RectF {
            x: 0.0,
            y: 0.0,
            width: 1280.0 * scale,
            height: 800.0 * scale,
        });
    let (x, y) = overlay_geometry::position_overlay_bottom_center(
        work,
        None,
        OVERLAY_W * scale,
        OVERLAY_H * scale,
        OVERLAY_MARGIN * scale,
    );
    (x.round() as i32, y.round() as i32)
}

#[cfg(windows)]
fn windows_overlay_physical(hwnd_raw: i64) -> Option<(i32, i32)> {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::HiDpi::GetDpiForWindow;
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsWindow};

    unsafe {
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        if !IsWindow(Some(hwnd)).as_bool() {
            return None;
        }
        let mut win = RECT::default();
        GetWindowRect(hwnd, &mut win).ok()?;
        let hmon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(hmon, &mut mi).as_bool() {
            return None;
        }
        let dpi = GetDpiForWindow(hwnd);
        let scale = if dpi > 0 {
            dpi as f64 / 96.0
        } else {
            1.0
        };
        let work = overlay_geometry::RectF {
            x: mi.rcWork.left as f64,
            y: mi.rcWork.top as f64,
            width: (mi.rcWork.right - mi.rcWork.left) as f64,
            height: (mi.rcWork.bottom - mi.rcWork.top) as f64,
        };
        let anchor = overlay_geometry::RectF {
            x: win.left as f64,
            y: win.top as f64,
            width: (win.right - win.left) as f64,
            height: (win.bottom - win.top) as f64,
        };
        let (x, y) = overlay_geometry::position_overlay_bottom_center(
            work,
            Some(anchor),
            OVERLAY_W * scale,
            OVERLAY_H * scale,
            OVERLAY_MARGIN * scale,
        );
        Some((x.round() as i32, y.round() as i32))
    }
}

/// Move the overlay with Win32 SetWindowPos. Tauri set_position alone often leaves
/// transparent always-on-top windows stuck on the previous monitor/drag position.
///
/// Important: never activate the overlay. Activating it steals focus from Edge/Discord
/// and many players pause → Live Captions stay on "Waiting for speech".
fn apply_overlay_screen_pos(
    win: &tauri::WebviewWindow,
    x: i32,
    y: i32,
    #[cfg_attr(not(windows), allow(unused_variables))] reveal: bool,
) {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW,
            SW_SHOWNOACTIVATE,
        };
        if let Ok(overlay_hwnd) = win.hwnd() {
            let mut flags = SWP_NOSIZE | SWP_NOACTIVATE;
            if reveal {
                flags |= SWP_SHOWWINDOW;
            }
            unsafe {
                let _ = SetWindowPos(
                    overlay_hwnd,
                    Some(HWND_TOPMOST),
                    x,
                    y,
                    0,
                    0,
                    flags,
                );
                // After Tauri hide(), SWP_SHOWWINDOW alone is often not enough for WebView2.
                if reveal {
                    let _ = ShowWindow(overlay_hwnd, SW_SHOWNOACTIVATE);
                }
            }
        }
    }
    let _ = win.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x, y }));
}

#[cfg(windows)]
fn restore_focus_to_target(hwnd_raw: i64) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        IsIconic, IsWindow, SetForegroundWindow, ShowWindow, SW_RESTORE,
    };
    if hwnd_raw == 0 {
        return;
    }
    unsafe {
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        if !IsWindow(Some(hwnd)).as_bool() {
            return;
        }
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        let _ = SetForegroundWindow(hwnd);
    }
}

#[cfg(not(windows))]
fn restore_focus_to_target(_hwnd_raw: i64) {}

async fn ensure_overlay_window(app: &tauri::AppHandle, hwnd: Option<i64>) -> Result<tauri::WebviewWindow, String> {
    let (x, y) = resolve_overlay_placement_physical(app, hwnd);
    if let Some(win) = app.get_webview_window("overlay") {
        apply_overlay_screen_pos(&win, x, y, true);
        // Required to reverse a previous hide_overlay() — native flags alone can leave it hidden.
        let _ = win.show();
        let _ = win.set_always_on_top(true);
        if let Some(target) = hwnd.filter(|h| *h != 0) {
            restore_focus_to_target(target);
        }
        return Ok(win);
    }

    let builder = tauri::WebviewWindowBuilder::new(
        app,
        "overlay",
        tauri::WebviewUrl::App("index.html#/overlay".into()),
    )
    .title("")
    .inner_size(OVERLAY_W, OVERLAY_H)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(true)
    .shadow(false)
    .focused(false);

    let win = builder.build().map_err(|e| e.to_string())?;
    apply_overlay_screen_pos(&win, x, y, true);
    let _ = win.show();
    let _ = win.set_always_on_top(true);
    if let Some(target) = hwnd.filter(|h| *h != 0) {
        restore_focus_to_target(target);
    }
    Ok(win)
}

#[tauri::command]
async fn toggle_overlay(app: tauri::AppHandle, hwnd: Option<i64>) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window("overlay") {
        let visible = win.is_visible().map_err(|e| e.to_string())?;
        if visible {
            let _ = win.set_always_on_top(false);
            win.hide().map_err(|e| e.to_string())?;
            // User dismissed the overlay → UI stops captions + ejects STT.
            let _ = app.emit("overlay-closed", ());
            Ok(false)
        } else {
            // Anchor to the currently selected captions window when provided.
            let _ = ensure_overlay_window(&app, hwnd).await?;
            Ok(true)
        }
    } else {
        let _ = ensure_overlay_window(&app, hwnd).await?;
        Ok(true)
    }
}

#[tauri::command]
async fn show_overlay(app: tauri::AppHandle, hwnd: Option<i64>) -> Result<(), String> {
    let _ = ensure_overlay_window(&app, hwnd).await?;
    Ok(())
}

#[tauri::command]
async fn hide_overlay(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("overlay") {
        // Drop always-on-top before hide so a later position tick cannot resurface it.
        let _ = win.set_always_on_top(false);
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn position_overlay(app: tauri::AppHandle, hwnd: Option<i64>) -> Result<(), String> {
    let (x, y) = resolve_overlay_placement_physical(&app, hwnd);
    if let Some(win) = app.get_webview_window("overlay") {
        // Never re-show a hidden overlay (Stop / X); only re-anchor while visible.
        if !win.is_visible().unwrap_or(false) {
            return Ok(());
        }
        // Move only — do not SHOWWINDOW/activate (keeps Edge/Discord audio playing).
        apply_overlay_screen_pos(&win, x, y, false);
        let _ = win.set_always_on_top(true);
    }
    Ok(())
}

#[tauri::command]
fn set_overlay_pinned(app: tauri::AppHandle, pinned: bool) -> Result<(), String> {
    let win = app
        .get_webview_window("overlay")
        .ok_or_else(|| "Overlay window not found".to_string())?;
    win.set_always_on_top(pinned).map_err(|e| e.to_string())
}

#[tauri::command]
fn send_toast(state: State<BackendState>, title: String, message: String, progress: Option<i32>) {
    notify::dispatch_toast(&state.app_root, &title, &message, progress);
}

#[tauri::command]
fn set_read_hotkey(app: tauri::AppHandle, accelerator: String) -> Result<(), String> {
    let gs = app.global_shortcut();
    gs.unregister_all().map_err(|e| e.to_string())?;
    let acc = accelerator.trim();
    if acc.is_empty() {
        return Ok(());
    }
    gs.register(acc).map_err(|e| e.to_string())
}

#[tauri::command]
fn update_tray(app: tauri::AppHandle, labels: tray::TrayLabels) -> Result<(), String> {
    tray::apply_labels(&app, &labels)
}

#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty()
        || trimmed.contains("://")
        || trimmed.starts_with("\\\\")
        || trimmed.starts_with("//")
    {
        return Err("Invalid local path.".to_string());
    }
    let raw_path = std::path::Path::new(trimmed);
    if !raw_path.exists() {
        return Err("Path does not exist.".to_string());
    }
    let canonical = std::fs::canonicalize(raw_path).unwrap_or_else(|_| raw_path.to_path_buf());
    let clean_str = {
        let s = canonical.to_string_lossy();
        #[cfg(windows)]
        {
            s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
        }
        #[cfg(not(windows))]
        {
            s.to_string()
        }
    };
    if clean_str.starts_with("\\\\") || clean_str.starts_with("//") {
        return Err("Network paths are not allowed.".to_string());
    }
    let p = std::path::Path::new(&clean_str);
    #[cfg(windows)]
    {
        let mut cmd = Command::new("explorer");
        if p.is_file() {
            cmd.arg(format!("/select,{}", clean_str));
        } else {
            cmd.arg(&clean_str);
        }
        cmd.spawn().map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if p.is_file() {
            cmd.args(["-R", &clean_str]);
        } else {
            cmd.arg(&clean_str);
        }
        cmd.spawn().map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        let reveal = if p.is_file() {
            p.parent()
                .map(|parent| parent.to_path_buf())
                .unwrap_or_else(|| p.to_path_buf())
        } else {
            p.to_path_buf()
        };
        Command::new("xdg-open")
            .arg(reveal)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = p;
        Err("Reveal in file manager is not supported on this platform".to_string())
    }
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
#[derive(serde::Deserialize)]
struct HotkeySettings {
    read_hotkey: Option<String>,
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
fn configured_read_hotkey(app_root: &std::path::Path) -> Option<String> {
    let text = std::fs::read_to_string(paths::data_dir(app_root).join("settings.json")).ok()?;
    let parsed: HotkeySettings = serde_json::from_str(&text).ok()?;
    parsed.read_hotkey.filter(|s| !s.trim().is_empty())
}

pub fn run() {
    let backend = BackendState::new();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    match event.state() {
                        // Capture target HWND before Alt opens the app menu.
                        ShortcutState::Pressed => {
                            selection::capture_foreground_for_hotkey();
                        }
                        // Read on Released; debounce chord key-ups that would spam toasts.
                        ShortcutState::Released => {
                            if !selection::try_begin_read() {
                                return;
                            }
                            let handle = app.clone();
                            std::thread::spawn(move || {
                                let payload = selection::read_selection();
                                let _ = handle.emit("read-selection", payload);
                            });
                        }
                    }
                })
                .build(),
        )
        .manage(backend)
        .setup(|app| {
            selection::initialize();
            tray::create_tray(app.handle())?;
            let handle = app.handle().clone();
            drop(tauri::async_runtime::spawn_blocking(move || {
                if let Err(err) = handle.state::<BackendState>().start() {
                    eprintln!("[Speech Studio] Backend startup warning: {err}");
                }
            }));
            if std::env::args().any(|arg| arg == "--minimized") {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.hide();
                }
            }
            #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
            {
                let root = app.state::<BackendState>().app_root.clone();
                if let Some(acc) = configured_read_hotkey(&root) {
                    if let Err(e) = app.global_shortcut().register(acc.as_str()) {
                        eprintln!("[Speech Studio] Could not register read hotkey '{acc}': {e}");
                    }
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if EXITING.load(Ordering::SeqCst) {
                        return;
                    }
                    api.prevent_close();
                    let _ = window.emit("close-requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_vram_status,
            get_backend_info,
            retry_backend_start,
            toggle_overlay,
            show_overlay,
            hide_overlay,
            position_overlay,
            set_overlay_pinned,
            audio_capture::list_audio_apps,
            audio_capture::start_live_captions,
            audio_capture::stop_live_captions,
            autostart::get_autostart_enabled,
            autostart::set_autostart_enabled,
            dialogs::pick_path,
            hide_main_window,
            quit_app,
            send_toast,
            reveal_in_explorer,
            set_read_hotkey,
            update_tray,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            EXITING.store(true, Ordering::SeqCst);
            audio_capture::stop_live_captions().ok();
            let state = app_handle.state::<BackendState>();
            state.shutdown();
        }
    });
}
