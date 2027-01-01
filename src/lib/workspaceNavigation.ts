import type { AppTabId } from "../types/persona";

export const WORKSPACE_PRIMARY_TABS = [
  "synthesize", "reader", "live", "editor", "crafter", "transcriber", "profiles", "persona",
] as const satisfies readonly AppTabId[];

export const WORKSPACE_SECONDARY_TABS = ["models", "settings"] as const satisfies readonly AppTabId[];

export const PLANNED_WORKSPACE_TABS = ["reader", "editor", "crafter"] as const;
export type PlannedWorkspaceTab = (typeof PLANNED_WORKSPACE_TABS)[number];

export function isPlannedWorkspace(tab: AppTabId): tab is PlannedWorkspaceTab {
  return PLANNED_WORKSPACE_TABS.some((planned) => planned === tab);
}

export const TRANSCRIBER_MODES = ["files", "live"] as const;
export type TranscriberMode = (typeof TRANSCRIBER_MODES)[number];

/** Retain the legacy Rust tray event; only its destination changes. */
export function resolveWorkspaceDestination(tab: AppTabId | "subtitles"): {
  tab: AppTabId;
  transcriberMode?: TranscriberMode;
} {
  return tab === "subtitles"
    ? { tab: "transcriber", transcriberMode: "live" }
    : { tab };
}

/** Panels stay mounted. Files receives this active flag for microphone cleanup. */
export function transcriberVisibility(workspaceActive: boolean, mode: TranscriberMode) {
  return {
    files: workspaceActive && mode === "files",
    live: workspaceActive && mode === "live",
  };
}

/** Standard keyboard navigation inside the two-tab mode switch. */
export function nextTranscriberMode(mode: TranscriberMode, key: string): TranscriberMode | undefined {
  if (key === "Home") return "files";
  if (key === "End") return "live";
  if (key === "ArrowLeft" || key === "ArrowRight") return mode === "files" ? "live" : "files";
  return undefined;
}
