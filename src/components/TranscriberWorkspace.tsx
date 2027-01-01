import type { KeyboardEvent } from "react";
import { Captions, FileAudio } from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../i18n";
import { nextTranscriberMode, transcriberVisibility, TRANSCRIBER_MODES, type TranscriberMode } from "../lib/workspaceNavigation";
import type { AppSettings, CatalogModelEntry } from "../types";
import { GlassCard } from "./GlassCard";
import { SubtitlesView } from "./SubtitlesView";
import { TranscriberView } from "./TranscriberView";

interface Props {
  active: boolean;
  mode: TranscriberMode;
  onModeChange: (mode: TranscriberMode) => void;
  baseUrl: string;
  catalog: CatalogModelEntry[];
  settings: AppSettings;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onAfterGpuAction: () => void;
  onSendToSynthesize: (text: string) => void;
  onSendToReader?: (text: string) => void;
  liveCaptionsSupported: boolean;
}

const ICONS = { files: FileAudio, live: Captions };

export function TranscriberWorkspace({
  active, mode, onModeChange, onSendToSynthesize, onSendToReader, liveCaptionsSupported, ...shared
}: Props) {
  const { t } = useI18n();
  const visible = transcriberVisibility(active, mode);
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = nextTranscriberMode(mode, event.key);
    if (!next) return;
    event.preventDefault();
    onModeChange(next);
    event.currentTarget.querySelector<HTMLButtonElement>(`#transcriber-mode-${next}`)?.focus();
  };
  return (
    <>
      <GlassCard translucent className="mb-2 flex shrink-0 items-center justify-center p-1.5">
        <div role="tablist" aria-label={t("transcriber.modeLabel")} onKeyDown={handleKeyDown}
             className="flex max-w-full items-center gap-1 rounded-full border p-1" style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}>
          {TRANSCRIBER_MODES.map((id) => {
            const selected = mode === id;
            const Icon = ICONS[id];
            return (
              <button
                key={id}
                type="button"
                id={`transcriber-mode-${id}`}
                role="tab"
                aria-selected={selected}
                aria-controls={`transcriber-panel-${id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => onModeChange(id)}
                className={clsx(
                  "flex min-w-0 items-center justify-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2",
                  selected ? "border-purple-400/55 bg-purple-500/20" : "border-transparent opacity-75 hover:bg-purple-500/10"
                )}
                style={{ color: "var(--text-primary)", outlineColor: "var(--accent-secondary)" }}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{t(`transcriber.mode.${id}`)}</span>
              </button>
            );
          })}
        </div>
      </GlassCard>
      {/* Both children stay mounted across mode and workspace switches. File mic
          cleanup follows the active flag; the desktop-caption overlay/history
          keeps its existing lifecycle independent of the visible panel. */}
      <div id="transcriber-panel-files" role="tabpanel" aria-labelledby="transcriber-mode-files"
           className={visible.files ? "flex flex-1 min-h-0 flex-col" : "hidden"}
           inert={visible.files ? undefined : true} aria-hidden={!visible.files}>
        <TranscriberView {...shared} active={visible.files} onSendToSynthesize={onSendToSynthesize} onSendToReader={onSendToReader} />
      </div>
      <div id="transcriber-panel-live" role="tabpanel" aria-labelledby="transcriber-mode-live"
           className={visible.live ? "flex flex-1 min-h-0 flex-col overflow-y-auto" : "hidden"}
           inert={visible.live ? undefined : true} aria-hidden={!visible.live}>
        <SubtitlesView {...shared} liveCaptionsSupported={liveCaptionsSupported} />
      </div>
    </>
  );
}
