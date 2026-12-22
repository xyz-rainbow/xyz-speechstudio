import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { isTauri } from "./api";

export interface DialogFilter {
  name: string;
  extensions: string[];
}

async function pickPathDevFallback(directory: boolean, title?: string): Promise<string | null> {
  try {
    const res = await fetch("http://127.0.0.1:8765/api/system/pick-path", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ directory, title: title ?? null }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { path?: string | null };
    return typeof data?.path === "string" && data.path.length > 0 ? data.path : null;
  } catch {
    return null;
  }
}

export async function pickFile(options?: {
  title?: string;
  filters?: DialogFilter[];
}): Promise<string | null> {
  if (!isTauri()) return pickPathDevFallback(false, options?.title);
  try {
    const res = await invoke<string | null>("pick_path", {
      directory: false,
      title: options?.title ?? null,
      filters: options?.filters ?? [],
    });
    return res ?? null;
  } catch {
    const fallback = await openDialog({
      multiple: false,
      directory: false,
      title: options?.title,
      filters: options?.filters,
    });
    return typeof fallback === "string" && fallback.length > 0 ? fallback : null;
  }
}

export async function pickFolder(options?: { title?: string }): Promise<string | null> {
  if (!isTauri()) return pickPathDevFallback(true, options?.title);
  try {
    const res = await invoke<string | null>("pick_path", {
      directory: true,
      title: options?.title ?? null,
      filters: [],
    });
    return res ?? null;
  } catch {
    const fallback = await openDialog({
      multiple: false,
      directory: true,
      title: options?.title,
    });
    return typeof fallback === "string" && fallback.length > 0 ? fallback : null;
  }
}
