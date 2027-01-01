import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  isPlannedWorkspace,
  nextTranscriberMode,
  resolveWorkspaceDestination,
  TRANSCRIBER_MODES,
  transcriberVisibility,
  WORKSPACE_PRIMARY_TABS,
  WORKSPACE_SECONDARY_TABS,
} from "../src/lib/workspaceNavigation.ts";

test("sidebar order separates working navigation and anchored tools", () => {
  assert.deepEqual(WORKSPACE_PRIMARY_TABS, [
    "synthesize", "reader", "live", "transcriber", "editor", "crafter", "persona", "profiles",
  ]);
  assert.deepEqual(WORKSPACE_SECONDARY_TABS, ["models", "settings"]);
  assert.equal(WORKSPACE_PRIMARY_TABS.includes("subtitles"), false);
  assert.equal(new Set([...WORKSPACE_PRIMARY_TABS, ...WORKSPACE_SECONDARY_TABS]).size, 10);
});

test("legacy Live Captions tray action opens Transcriber in live mode", () => {
  assert.deepEqual(resolveWorkspaceDestination("subtitles"), {
    tab: "transcriber", transcriberMode: "live",
  });
  assert.deepEqual(resolveWorkspaceDestination("transcriber"), { tab: "transcriber" });
  assert.deepEqual(resolveWorkspaceDestination("live"), { tab: "live" });
  assert.deepEqual(resolveWorkspaceDestination("updates"), { tab: "updates" });
});

test("Files activation follows both workspace and mode switches", () => {
  assert.deepEqual(transcriberVisibility(true, "files"), { files: true, live: false });
  assert.deepEqual(transcriberVisibility(true, "live"), { files: false, live: true });
  assert.deepEqual(transcriberVisibility(false, "files"), { files: false, live: false });
  assert.deepEqual(transcriberVisibility(false, "live"), { files: false, live: false });
});

test("mode keyboard navigation wraps and supports Home and End", () => {
  assert.deepEqual(TRANSCRIBER_MODES, ["files", "live"]);
  assert.equal(nextTranscriberMode("files", "ArrowRight"), "live");
  assert.equal(nextTranscriberMode("files", "ArrowLeft"), "live");
  assert.equal(nextTranscriberMode("live", "ArrowRight"), "files");
  assert.equal(nextTranscriberMode("live", "ArrowLeft"), "files");
  assert.equal(nextTranscriberMode("live", "Home"), "files");
  assert.equal(nextTranscriberMode("files", "End"), "live");
  assert.equal(nextTranscriberMode("files", "Tab"), undefined);
});

test("planned sections and mode tabs have explicit translations in both UI languages", () => {
  assert.deepEqual(WORKSPACE_PRIMARY_TABS.filter(isPlannedWorkspace), ["reader", "editor", "crafter"]);
  for (const lang of ["en", "es"]) {
    const locale = JSON.parse(readFileSync(new URL(`../src/i18n/locales/${lang}.json`, import.meta.url), "utf-8"));
    for (const tab of [...WORKSPACE_PRIMARY_TABS, ...WORKSPACE_SECONDARY_TABS]) {
      assert.ok(locale.nav[tab]);
      if (isPlannedWorkspace(tab)) {
        assert.ok(locale.plannedWorkspace[tab]);
      }
    }
    assert.ok(locale.plannedWorkspace.status && locale.plannedWorkspace.unavailable);
    assert.ok(locale.transcriber.modeLabel && locale.transcriber.mode.files && locale.transcriber.mode.live);
    assert.ok(locale.subtitles.start && locale.subtitles.stop && locale.tray.subtitles);
  }
});
