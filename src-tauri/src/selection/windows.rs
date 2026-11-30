use std::ffi::c_void;
use std::sync::Once;
use std::sync::atomic::{AtomicIsize, AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use windows::core::Interface;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTextPattern, IUIAutomationTreeWalker,
    SetWinEventHook, UIA_TextPatternId, HWINEVENTHOOK,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetMessageW, GetWindowThreadProcessId,
    IsIconic, IsWindow, SetForegroundWindow, ShowWindow, TranslateMessage, EVENT_OBJECT_FOCUS, GUITHREADINFO,
    MSG, SW_RESTORE, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
};
use windows::Win32::Foundation::HWND;

/// Last focused window that is not a popup menu and not this process.
static LAST_TEXT_HWND: AtomicIsize = AtomicIsize::new(0);

/// Foreground window captured on hotkey Pressed (before Alt opens a menu).
static HOTKEY_TARGET_HWND: AtomicIsize = AtomicIsize::new(0);

/// Millis since UNIX epoch of last emitted read — debounce spam from chord key releases.
static LAST_READ_EMIT_MS: AtomicU64 = AtomicU64::new(0);

const READ_DEBOUNCE_MS: u64 = 900;

/// Snapshot the foreground HWND as soon as the accelerator is pressed.
pub fn capture_foreground_for_hotkey() {
    ensure_focus_hook();
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() || is_menu_class(hwnd) || is_own_process(hwnd) {
            return;
        }
        HOTKEY_TARGET_HWND.store(hwnd.0 as isize, Ordering::SeqCst);
        LAST_TEXT_HWND.store(hwnd.0 as isize, Ordering::Relaxed);
    }
}

/// Returns false when another read was emitted too recently (skip duplicate Released).
pub fn try_begin_read() -> bool {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let prev = LAST_READ_EMIT_MS.load(Ordering::SeqCst);
    if now.saturating_sub(prev) < READ_DEBOUNCE_MS {
        return false;
    }
    LAST_READ_EMIT_MS.store(now, Ordering::SeqCst);
    true
}

/// Reads the currently selected text. Never touches the clipboard.
pub fn read_selected_text() -> Option<String> {
    ensure_focus_hook();
    // Alt accelerators often open the target app's menu; wait for it to settle,
    // then force focus back to the window we captured on Pressed.
    std::thread::sleep(Duration::from_millis(80));
    restore_hotkey_target_focus();
    std::thread::sleep(Duration::from_millis(40));
    unsafe {
        let init = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let inited = init.is_ok();
        let text = query_selection();
        if inited {
            CoUninitialize();
        }
        text
    }
}

fn restore_hotkey_target_focus() {
    // Prefer the HWND captured on Pressed (before Alt steals focus to a menu).
    let preferred = {
        let hot = HOTKEY_TARGET_HWND.load(Ordering::SeqCst);
        if hot != 0 {
            hot
        } else {
            LAST_TEXT_HWND.load(Ordering::Relaxed)
        }
    };
    if preferred == 0 {
        return;
    }
    unsafe {
        let hwnd = HWND(preferred as *mut c_void);
        if !IsWindow(Some(hwnd)).as_bool() || is_menu_class(hwnd) || is_own_process(hwnd) {
            return;
        }
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        let _ = SetForegroundWindow(hwnd);
    }
}

pub(super) fn ensure_focus_hook() {
    static START: Once = Once::new();
    START.call_once(|| {
        std::thread::spawn(|| unsafe {
            let hook = SetWinEventHook(
                EVENT_OBJECT_FOCUS,
                EVENT_OBJECT_FOCUS,
                None,
                Some(on_focus),
                0,
                0,
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
            );
            if hook.is_invalid() {
                return;
            }
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            let _ = hook;
        });
    });
}

unsafe extern "system" fn on_focus(
    _hook: HWINEVENTHOOK,
    _event: u32,
    hwnd: HWND,
    _id_object: i32,
    _id_child: i32,
    _thread: u32,
    _time: u32,
) {
    if hwnd.0.is_null() || is_menu_class(hwnd) {
        return;
    }
    LAST_TEXT_HWND.store(hwnd.0 as isize, Ordering::Relaxed);
}

fn is_menu_class(hwnd: HWND) -> bool {
    let mut buf = [0u16; 64];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    if n <= 0 {
        return false;
    }
    let class = String::from_utf16_lossy(&buf[..n as usize]);
    class == "#32768"
        || class.eq_ignore_ascii_case("SysShadow")
        || class.eq_ignore_ascii_case("Chrome_WidgetWin_2") // Edge/Chrome menu popups
}

fn query_selection() -> Option<String> {
    let automation: IUIAutomation =
        unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.ok()?;
    let walker = unsafe { automation.RawViewWalker() }.ok();

    let started = Instant::now();
    let mut attempt = 0u32;
    while started.elapsed() < Duration::from_millis(450) {
        if attempt > 0 {
            restore_hotkey_target_focus();
        }
        if let Some(text) = read_once(&automation, walker.as_ref()) {
            return Some(text);
        }
        attempt += 1;
        std::thread::sleep(Duration::from_millis(35 + attempt as u64 * 15));
    }
    None
}

fn read_once(automation: &IUIAutomation, walker: Option<&IUIAutomationTreeWalker>) -> Option<String> {
    unsafe {
        if let Ok(focused) = automation.GetFocusedElement() {
            if let Some(text) = selection_in_chain(walker, focused) {
                return Some(text);
            }
        }
    }

    for hwnd in focus_candidates() {
        let Ok(element) = (unsafe { automation.ElementFromHandle(hwnd) }) else {
            continue;
        };
        if let Some(text) = selection_in_chain(walker, element) {
            return Some(text);
        }
    }
    None
}

fn focus_candidates() -> Vec<HWND> {
    let mut out: Vec<HWND> = Vec::with_capacity(6);
    let mut push = |hwnd: HWND| {
        if hwnd.0.is_null() {
            return;
        }
        if unsafe { !IsWindow(Some(hwnd)).as_bool() } {
            return;
        }
        if is_own_process(hwnd) || is_menu_class(hwnd) {
            return;
        }
        if out.iter().any(|h| h.0 == hwnd.0) {
            return;
        }
        out.push(hwnd);
    };

    let hot = HOTKEY_TARGET_HWND.load(Ordering::SeqCst);
    if hot != 0 {
        push(HWND(hot as *mut c_void));
    }

    unsafe {
        let mut info = GUITHREADINFO {
            cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
            ..GUITHREADINFO::default()
        };
        if GetGUIThreadInfo(0, &mut info).is_ok() {
            push(info.hwndCaret);
            push(info.hwndFocus);
            push(info.hwndActive);
        }
        push(GetForegroundWindow());
    }

    let cached = LAST_TEXT_HWND.load(Ordering::Relaxed);
    if cached != 0 {
        push(HWND(cached as *mut c_void));
    }
    out
}

fn is_own_process(hwnd: HWND) -> bool {
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&raw mut pid));
    }
    pid == std::process::id()
}

fn selection_in_chain(
    walker: Option<&IUIAutomationTreeWalker>,
    mut element: IUIAutomationElement,
) -> Option<String> {
    for _ in 0..12 {
        if let Some(text) = selection_of(&element) {
            return Some(text);
        }
        let Some(walker) = walker else {
            break;
        };
        let parent = unsafe { walker.GetParentElement(&element) }.ok()?;
        if Interface::as_raw(&parent) == Interface::as_raw(&element) {
            break;
        }
        element = parent;
    }
    None
}

fn selection_of(element: &IUIAutomationElement) -> Option<String> {
    unsafe {
        let pattern = element.GetCurrentPattern(UIA_TextPatternId).ok()?;
        let text_pattern: IUIAutomationTextPattern = pattern.cast().ok()?;
        let ranges = text_pattern.GetSelection().ok()?;
        let count = ranges.Length().ok()?;
        if count <= 0 {
            return None;
        }
        let mut out = String::new();
        for i in 0..count {
            let range = ranges.GetElement(i).ok()?;
            let piece = range.GetText(-1).ok()?.to_string();
            if piece.trim().is_empty() {
                continue;
            }
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(piece.trim());
        }
        let trimmed = out.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }
}
