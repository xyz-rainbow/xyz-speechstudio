import React from "react";
import { Lock, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../i18n";
import type { ParameterSpec } from "../types";
import { StudioSelect } from "./StudioSelect";

interface LiveSettingsDrawerProps {
  open: boolean;
  mode: "live_call" | "session";
  schema: ParameterSpec[];
  values: Record<string, unknown>;
  micDeviceId: string;
  micOptions: Array<{ value: string; label: string }>;
  outputVolume: number;
  inlineCaptions: boolean;
  desktopOverlay: boolean;
  vadSensitivity: number;
  onMicChange: (deviceId: string) => void;
  onOutputVolumeChange: (vol: number) => void;
  onToggleInlineCaptions: () => void;
  onToggleDesktopOverlay: () => void;
  onVadChange: (val: number) => void;
  onValuesChange: (next: Record<string, unknown>) => void;
  onApplyReconnect?: () => void;
  onClose: () => void;
}

export const LiveSettingsDrawer: React.FC<LiveSettingsDrawerProps> = ({
  open,
  mode,
  schema,
  values,
  micDeviceId,
  micOptions,
  outputVolume,
  inlineCaptions,
  desktopOverlay,
  vadSensitivity,
  onMicChange,
  onOutputVolumeChange,
  onToggleInlineCaptions,
  onToggleDesktopOverlay,
  onVadChange,
  onValuesChange,
  onApplyReconnect,
  onClose,
}) => {
  const { t } = useI18n();

  if (!open) return null;

  const liveParams = schema.filter((p) => p.mutable_live);
  const lockedParams = schema.filter((p) => !p.mutable_live);

  const setField = (key: string, val: unknown) => {
    onValuesChange({ ...values, [key]: val });
  };

  return (
    <div
      className="fixed top-3 right-3 bottom-3 z-40 w-[330px] max-w-[92vw] rounded-[22px] border backdrop-blur-2xl flex flex-col overflow-hidden shadow-2xl"
      style={{
        backgroundColor: "var(--bg-surface-strong)",
        borderColor: "var(--border-neon)",
        boxShadow: "var(--glow-card)",
      }}
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 shrink-0">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="w-4 h-4 text-cyan-400" />
          <span className="text-sm font-semibold">{t("live.settingsTitle")}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="w-7 h-7 rounded-full flex items-center justify-center opacity-70 hover:opacity-100"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
        {/* Live controls (instant effect) */}
        <section className="flex flex-col gap-3">
          <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-300">
            {t("live.settingsLive")}
          </span>

          <div className="flex flex-col gap-1">
            <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {t("live.microphone")}
            </span>
            <StudioSelect
              value={micDeviceId}
              options={micOptions}
              onChange={onMicChange}
            />
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex justify-between text-[11px]" style={{ color: "var(--text-secondary)" }}>
              <span>{t("live.outputVolume")}</span>
              <span className="font-mono">{Math.round(outputVolume * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={outputVolume}
              onChange={(e) => onOutputVolumeChange(parseFloat(e.target.value))}
              className="w-full accent-cyan-400"
            />
          </div>

          {mode === "live_call" && (
            <div className="flex flex-col gap-1">
              <div className="flex justify-between text-[11px]" style={{ color: "var(--text-secondary)" }}>
                <span>{t("live.vadSensitivity")}</span>
                <span className="font-mono">{vadSensitivity.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.01}
                max={0.12}
                step={0.005}
                value={vadSensitivity}
                onChange={(e) => onVadChange(parseFloat(e.target.value))}
                className="w-full accent-purple-500"
              />
            </div>
          )}

          <div className="flex items-center justify-between">
            <span className="text-xs">{t("live.inlineCaptions")}</span>
            <button
              type="button"
              onClick={onToggleInlineCaptions}
              className={clsx(
                "w-10 h-5 rounded-full p-0.5 transition-colors border",
                inlineCaptions
                  ? "bg-cyan-500/40 border-cyan-400/60"
                  : "bg-white/10 border-white/15"
              )}
            >
              <span
                className={clsx(
                  "block w-3.5 h-3.5 rounded-full bg-white transition-transform",
                  inlineCaptions ? "translate-x-5" : "translate-x-0"
                )}
              />
            </button>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-xs">{t("live.desktopOverlay")}</span>
            <button
              type="button"
              onClick={onToggleDesktopOverlay}
              className={clsx(
                "w-10 h-5 rounded-full p-0.5 transition-colors border",
                desktopOverlay
                  ? "bg-purple-500/40 border-purple-400/60"
                  : "bg-white/10 border-white/15"
              )}
            >
              <span
                className={clsx(
                  "block w-3.5 h-3.5 rounded-full bg-white transition-transform",
                  desktopOverlay ? "translate-x-5" : "translate-x-0"
                )}
              />
            </button>
          </div>

          {liveParams.map((spec) => {
            const label = spec.label_key ? t(spec.label_key) : spec.label;
            const val = values[spec.key] ?? spec.default ?? "";
            if (spec.kind === "text") {
              return (
                <div key={spec.key} className="flex flex-col gap-1">
                  <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    {label}
                  </span>
                  <textarea
                    rows={2}
                    value={String(val)}
                    onChange={(e) => setField(spec.key, e.target.value)}
                    className="rounded-xl border px-2.5 py-1.5 text-xs outline-hidden resize-none"
                    style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
                  />
                </div>
              );
            }
            if (spec.kind === "float" || spec.kind === "int") {
              return (
                <div key={spec.key} className="flex flex-col gap-1">
                  <div className="flex justify-between text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    <span>{label}</span>
                    <span className="font-mono">{String(val)}</span>
                  </div>
                  <input
                    type="range"
                    min={spec.min ?? 0}
                    max={spec.max ?? 2}
                    step={spec.step ?? (spec.kind === "int" ? 1 : 0.05)}
                    value={Number(val) || 0}
                    onChange={(e) =>
                      setField(
                        spec.key,
                        spec.kind === "int" ? parseInt(e.target.value, 10) : parseFloat(e.target.value)
                      )
                    }
                    className="w-full accent-purple-500"
                  />
                </div>
              );
            }
            return null;
          })}
        </section>

        {/* Locked per-session params (speech.cpp S2S) */}
        {lockedParams.length > 0 && (
          <section className="flex flex-col gap-2.5 pt-3 border-t border-white/10">
            <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
              <Lock className="w-3 h-3" />
              <span>{t("live.settingsSession")}</span>
            </div>

            {lockedParams
              .filter((p) => p.kind !== "voice_ref")
              .map((spec) => {
                const label = spec.label_key ? t(spec.label_key) : spec.label;
                const val = values[spec.key] ?? spec.default ?? "";
                if (spec.kind === "enum") {
                  return (
                    <div key={spec.key} className="flex flex-col gap-1">
                      <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                        {label}
                      </span>
                      <StudioSelect
                        value={String(val)}
                        options={(spec.choices || []).map((c) => ({ value: c, label: c || "—" }))}
                        onChange={(v) => setField(spec.key, v)}
                      />
                    </div>
                  );
                }
                if (spec.kind === "bool") {
                  return (
                    <div key={spec.key} className="flex items-center justify-between">
                      <span className="text-xs opacity-75">{label}</span>
                      <button
                        type="button"
                        onClick={() => setField(spec.key, !val)}
                        className={clsx(
                          "w-9 h-5 rounded-full p-0.5 border",
                          val ? "bg-purple-500/40 border-purple-400/50" : "bg-white/10 border-white/15"
                        )}
                      >
                        <span
                          className={clsx(
                            "block w-3.5 h-3.5 rounded-full bg-white transition-transform",
                            val ? "translate-x-4" : "translate-x-0"
                          )}
                        />
                      </button>
                    </div>
                  );
                }
                return (
                  <div key={spec.key} className="flex flex-col gap-1">
                    <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                      {label}
                    </span>
                    <input
                      type={spec.kind === "float" || spec.kind === "int" ? "number" : "text"}
                      min={spec.min ?? undefined}
                      max={spec.max ?? undefined}
                      step={spec.step ?? (spec.kind === "int" ? 1 : "any")}
                      value={String(val)}
                      onChange={({ target }) => setField(spec.key,
                        target.type === "number" && target.value !== "" ? target.valueAsNumber : target.value)}
                      className="h-8 rounded-full border px-3 text-xs outline-hidden"
                      style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
                    />
                  </div>
                );
              })}

            {onApplyReconnect && (
              <button
                type="button"
                onClick={onApplyReconnect}
                className="mt-1 h-9 inline-flex items-center justify-center gap-1.5 rounded-full border border-cyan-400/55 bg-cyan-500/15 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {t("live.applyReconnect")}
              </button>
            )}
          </section>
        )}
      </div>
    </div>
  );
};
