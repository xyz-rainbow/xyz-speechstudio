import React, { useMemo, useRef, useState } from "react";
import { Download, SlidersHorizontal, Upload, X } from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../i18n";
import type { ParameterSpec, VoiceProfile } from "../types";
import { GlassCard } from "./GlassCard";
import { StudioSelect } from "./StudioSelect";

interface SchemaConfigModalProps {
  open: boolean;
  title?: string;
  schema: ParameterSpec[];
  values: Record<string, unknown>;
  profiles: VoiceProfile[];
  onChange: (next: Record<string, unknown>) => void;
  onClose: () => void;
}

const GROUP_ORDER: Array<ParameterSpec["group"]> = [
  "identity",
  "context",
  "turn_taking",
  "sampling",
  "voice",
  "system",
];

export const SchemaConfigModal: React.FC<SchemaConfigModalProps> = ({
  open,
  title,
  schema,
  values,
  profiles,
  onChange,
  onClose,
}) => {
  const { t } = useI18n();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const groups = useMemo(() => {
    const present = new Set(schema.map((s) => s.group));
    return GROUP_ORDER.filter((g) => present.has(g));
  }, [schema]);

  const [activeGroup, setActiveGroup] = useState<ParameterSpec["group"]>("identity");
  const effectiveGroup = groups.includes(activeGroup) ? activeGroup : groups[0] || "identity";

  const visibleSpecs = useMemo(
    () => schema.filter((s) => s.group === effectiveGroup),
    [schema, effectiveGroup]
  );

  if (!open) return null;

  const groupLabel = (g: ParameterSpec["group"]) => {
    switch (g) {
      case "identity":
        return t("live.groupIdentity");
      case "context":
        return t("live.groupContext");
      case "turn_taking":
        return t("live.groupTurnTaking");
      case "sampling":
        return t("live.groupSampling");
      case "voice":
        return t("live.groupVoice");
      case "system":
        return t("live.groupSystem");
    }
  };

  const setField = (key: string, val: unknown) => {
    onChange({ ...values, [key]: val });
  };

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(values, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "live-preset.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
      if (parsed && typeof parsed === "object") {
        onChange({ ...values, ...parsed });
      }
    } catch {
      // ignore invalid JSON
    } finally {
      ev.target.value = "";
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
    >
      <GlassCard className="w-full max-w-2xl max-h-[84vh] p-4 flex flex-col gap-3 overflow-hidden">
        <div className="flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-cyan-400" />
            <h3 className="text-sm font-semibold">{title || t("live.customTitle")}</h3>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border text-[11px] hover:border-cyan-400/50"
              style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
            >
              <Upload className="w-3 h-3" />
              {t("live.importJson")}
            </button>
            <button
              type="button"
              onClick={handleExport}
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border text-[11px] hover:border-cyan-400/50"
              style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
            >
              <Download className="w-3 h-3" />
              {t("live.exportJson")}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-7 h-7 rounded-full flex items-center justify-center opacity-70 hover:opacity-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <input ref={fileRef} type="file" accept=".json" className="hidden" onChange={handleImport} />
        </div>

        {/* Grouped tabs */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-white/10 pb-2 shrink-0">
          {groups.map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => setActiveGroup(g)}
              className={clsx(
                "rounded-full px-3 py-1 text-xs font-medium border transition-colors",
                effectiveGroup === g
                  ? "border-purple-400/60 bg-purple-500/20 text-purple-100"
                  : "border-transparent opacity-65 hover:opacity-100"
              )}
            >
              {groupLabel(g)}
            </button>
          ))}
        </div>

        {/* Dynamic fields */}
        <div className="flex-1 overflow-y-auto pr-1 flex flex-col gap-3">
          {visibleSpecs.map((spec) => {
            const label = spec.label_key ? t(spec.label_key) : spec.label;
            const rawVal = values[spec.key] ?? spec.default ?? "";

            if (spec.kind === "bool") {
              const checked = Boolean(rawVal);
              return (
                <div
                  key={spec.key}
                  className="flex items-center justify-between rounded-2xl border px-3.5 py-2.5"
                  style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
                >
                  <span className="text-xs font-medium">{label}</span>
                  <button
                    type="button"
                    onClick={() => setField(spec.key, !checked)}
                    className={clsx(
                      "w-11 h-6 rounded-full p-0.5 transition-colors border",
                      checked
                        ? "bg-emerald-500/35 border-emerald-400/60"
                        : "bg-white/10 border-white/15"
                    )}
                  >
                    <span
                      className={clsx(
                        "block w-4.5 h-4.5 w-[18px] h-[18px] rounded-full bg-white transition-transform",
                        checked ? "translate-x-5" : "translate-x-0"
                      )}
                    />
                  </button>
                </div>
              );
            }

            if (spec.kind === "enum") {
              const opts = (spec.choices || []).map((c) => ({
                value: c,
                label: c === "" ? "—" : c,
              }));
              return (
                <div key={spec.key} className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                    {label}
                  </span>
                  <StudioSelect
                    value={String(rawVal)}
                    options={opts}
                    onChange={(v) => setField(spec.key, v)}
                  />
                </div>
              );
            }

            if (spec.kind === "voice_ref") {
              const opts = [
                { value: "", label: t("live.defaultVoice") },
                ...profiles.map((p) => ({
                  value: p.id,
                  label: p.name,
                  subtitle: p.language,
                  statusColor: p.ready ? ("emerald" as const) : ("muted" as const),
                })),
              ];
              return (
                <div key={spec.key} className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                    {label}
                  </span>
                  <StudioSelect
                    value={String(rawVal)}
                    options={opts}
                    onChange={(v) => setField(spec.key, v)}
                  />
                </div>
              );
            }

            if (spec.kind === "float" || spec.kind === "int") {
              const hasBounds = spec.min != null && spec.max != null && spec.max - spec.min <= 3600;
              const numVal = rawVal === "" || rawVal == null ? "" : Number(rawVal);
              return (
                <div key={spec.key} className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                      {label}
                    </span>
                    <input
                      type="number"
                      value={numVal}
                      min={spec.min ?? undefined}
                      max={spec.max ?? undefined}
                      step={spec.step ?? (spec.kind === "int" ? 1 : 0.05)}
                      onChange={(e) => {
                        const txt = e.target.value;
                        if (txt === "") {
                          setField(spec.key, "");
                        } else {
                          const parsed = spec.kind === "int" ? parseInt(txt, 10) : parseFloat(txt);
                          if (!Number.isNaN(parsed)) setField(spec.key, parsed);
                        }
                      }}
                      className="w-24 h-7 rounded-full border px-2.5 text-xs font-mono text-right outline-hidden"
                      style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
                    />
                  </div>
                  {hasBounds && (
                    <input
                      type="range"
                      min={spec.min!}
                      max={spec.max!}
                      step={spec.step ?? (spec.kind === "int" ? 1 : 0.05)}
                      value={typeof numVal === "number" ? numVal : spec.min!}
                      onChange={(e) => {
                        const parsed =
                          spec.kind === "int" ? parseInt(e.target.value, 10) : parseFloat(e.target.value);
                        setField(spec.key, parsed);
                      }}
                      className="w-full accent-purple-500"
                    />
                  )}
                </div>
              );
            }

            if (spec.kind === "text") {
              return (
                <div key={spec.key} className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                    {label}
                  </span>
                  <textarea
                    rows={3}
                    value={String(rawVal)}
                    onChange={(e) => setField(spec.key, e.target.value)}
                    className="w-full rounded-2xl border px-3 py-2 text-xs outline-hidden resize-none"
                    style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
                  />
                </div>
              );
            }

            return (
              <div key={spec.key} className="flex flex-col gap-1">
                <span className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                  {label}
                </span>
                <input
                  value={String(rawVal)}
                  onChange={(e) => setField(spec.key, e.target.value)}
                  className="h-9 rounded-full border px-3 text-xs outline-hidden"
                  style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
                />
              </div>
            );
          })}
        </div>

        <div className="flex justify-end pt-1 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-4 rounded-full border border-purple-400/60 bg-purple-500/20 text-xs font-semibold text-purple-100"
          >
            {t("live.done")}
          </button>
        </div>
      </GlassCard>
    </div>
  );
};
