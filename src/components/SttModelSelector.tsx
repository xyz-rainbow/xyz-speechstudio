import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../i18n";
import type { AppSettings, CatalogModelEntry } from "../types";
import { endpointProviderSubtitle } from "../utils/endpointPresets";
import { buildLocalSttOptions } from "../utils/sttOptions";

interface SttModelSelectorProps {
  catalog: CatalogModelEntry[];
  settings: AppSettings;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  disabled?: boolean;
}

export const SttModelSelector: React.FC<SttModelSelectorProps> = ({
  catalog,
  settings,
  onSaveSettings,
  disabled = false,
}) => {
  const { t } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const menuRef = useRef<HTMLButtonElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (disabled && menuOpen) {
      setMenuOpen(false);
    }
  }, [disabled, menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (
        menuRef.current &&
        !menuRef.current.contains(target) &&
        !dropdownRef.current?.contains(target)
      ) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  useLayoutEffect(() => {
    if (!menuOpen) {
      setMenuPos((prev) => (prev === null ? prev : null));
      return;
    }

    let observer: ResizeObserver | null = null;

    const updatePos = () => {
      const trigger = menuRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const pad = 8;
      const gap = 6;
      const cap = 320;
      const availW = window.innerWidth - pad * 2;
      // Keep the menu near the trigger width, then clamp so it stays on screen.
      let width = Math.min(320, Math.max(rect.width, 260));
      if (width > availW) width = Math.max(0, availW);
      width = Math.round(width);

      const spaceBelow = window.innerHeight - rect.bottom - pad;
      const spaceAbove = rect.top - pad;
      // Footer: little room below, so open up. Open down only when that side has more room.
      const openUp = spaceAbove >= spaceBelow;
      const available = Math.max(0, (openUp ? spaceAbove : spaceBelow) - gap);
      const maxHeight = Math.round(Math.min(cap, available));

      const node = dropdownRef.current;
      if (node) {
        const widthPx = `${width}px`;
        const maxPx = `${maxHeight}px`;
        if (node.style.width !== widthPx) node.style.width = widthPx;
        if (node.style.maxHeight !== maxPx) node.style.maxHeight = maxPx;
      }
      // Position with the laid-out height. A reserved min-height leaves a gap and the menu floats mid-card.
      const measured = node?.offsetHeight ?? 0;
      const used = measured > 0 ? Math.min(measured, maxHeight > 0 ? maxHeight : measured) : maxHeight;

      let left = Math.round(rect.right - width);
      const maxLeft = window.innerWidth - width - pad;
      left = Math.round(Math.max(pad, Math.min(left, Math.max(pad, maxLeft))));
      const top = Math.round(
        openUp ? Math.max(pad, rect.top - gap - used) : rect.bottom + gap
      );

      setMenuPos((prev) => {
        if (
          prev &&
          prev.top === top &&
          prev.left === left &&
          prev.width === width &&
          prev.maxHeight === maxHeight
        ) {
          return prev;
        }
        return { top, left, width, maxHeight };
      });
    };

    const attachObserver = () => {
      const el = dropdownRef.current;
      if (!el || observer || typeof ResizeObserver === "undefined") return;
      observer = new ResizeObserver(() => updatePos());
      observer.observe(el);
    };

    updatePos();
    attachObserver();
    // Second pass: the portal's real height is only reliable after this commit's layout.
    const raf = requestAnimationFrame(() => {
      updatePos();
      attachObserver();
    });
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
    };
  }, [menuOpen]);

  const sttEndpoints = settings.external_endpoints.filter((e) => e.kind === "stt");
  const activeEp = sttEndpoints.find((e) => e.id === settings.active_stt_endpoint_id);
  const isEndpointMode = settings.stt_source === "endpoint";

  const localOptions = useMemo(() => buildLocalSttOptions(catalog), [catalog]);

  const activeLocal =
    localOptions.find((m) => m.id === settings.active_stt_model) ||
    localOptions.find(
      (m) =>
        m.baseId === settings.active_stt_model &&
        m.id.endsWith("-int8_float16")
    ) ||
    localOptions.find((m) => m.baseId === settings.active_stt_model) ||
    localOptions.find((m) => settings.active_stt_model.startsWith(`${m.baseId}-`)) ||
    localOptions[0];
  const sourceLabel = isEndpointMode
    ? `${t("models.externalGroup")} · ${activeEp ? activeEp.name : t("transcriber.unconfigured")}`
    : activeLocal
      ? `${t("models.local")} · ${activeLocal.name} (${settings.stt_device.toUpperCase()})`
      : `${t("models.local")} · ${t("models.noLocalInstalled")}`;

  // If settings still point at an uninstallable/unsupported STT (e.g. old Parakeet ONNX),
  // persist the displayed runnable option so Live Captions does not keep routing wrong.
  useEffect(() => {
    if (settings.stt_source !== "local" || !activeLocal) return;
    if (activeLocal.id === settings.active_stt_model) return;
    const known =
      localOptions.some((m) => m.id === settings.active_stt_model) ||
      localOptions.some((m) => m.baseId === settings.active_stt_model) ||
      localOptions.some((m) => settings.active_stt_model.startsWith(`${m.baseId}-`));
    if (known) return;
    void onSaveSettings({
      ...settings,
      stt_source: "local",
      active_stt_model: activeLocal.id,
    });
  }, [activeLocal, localOptions, onSaveSettings, settings]);

  const selectLocalModel = async (id: string) => {
    setMenuOpen(false);
    if (settings.stt_source === "local" && id === settings.active_stt_model) return;
    await onSaveSettings({
      ...settings,
      stt_source: "local",
      active_stt_model: id,
    });
  };

  const selectEndpoint = async (id: string) => {
    setMenuOpen(false);
    if (settings.stt_source === "endpoint" && id === settings.active_stt_endpoint_id) return;
    await onSaveSettings({
      ...settings,
      stt_source: "endpoint",
      active_stt_endpoint_id: id,
    });
  };

  return (
    <div className="relative">
      <button
        ref={menuRef}
        type="button"
        disabled={disabled}
        onClick={() => setMenuOpen((v) => !v)}
        title={sourceLabel}
        className="w-[225px] h-[36px] inline-flex items-center justify-between gap-1.5 rounded-full px-3 py-2 text-xs font-mono border transition-colors hover:brightness-110 disabled:opacity-50"
        style={{
          backgroundColor: "var(--bg-input)",
          borderColor: isEndpointMode
            ? "rgba(16,185,129,0.45)"
            : "rgba(6,182,212,0.45)",
          color: isEndpointMode ? "#34d399" : "#67e8f9",
        }}
      >
        <span className="truncate">{sourceLabel}</span>
        <ChevronDown
          className={clsx("w-3.5 h-3.5 shrink-0 transition-transform", menuOpen && "rotate-180")}
        />
      </button>

      {menuOpen &&
        createPortal(
          <div
            ref={dropdownRef}
            data-ss-overlay="stt-menu"
            className="fixed z-[9999] overflow-y-auto rounded-2xl border p-1.5 shadow-2xl backdrop-blur-xl flex flex-col gap-0.5"
            style={{
              top: menuPos?.top ?? 0,
              left: menuPos?.left ?? 0,
              width: menuPos?.width,
              maxHeight: menuPos?.maxHeight,
              visibility: menuPos ? "visible" : "hidden",
              pointerEvents: menuPos ? "auto" : "none",
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-glass)",
            }}
          >
            <span
              className="px-2.5 pt-1 pb-0.5 text-[10px] font-mono uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              {t("models.local")}
            </span>

            {localOptions.length > 0 ? (
              localOptions.map((m) => {
                const active = !isEndpointMode && m.id === activeLocal?.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => void selectLocalModel(m.id)}
                    className={clsx(
                      "w-full text-left rounded-xl px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 hover:bg-white/10",
                      active && "bg-cyan-500/15 text-cyan-200"
                    )}
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{m.name}</div>
                      <div className="text-[10px] font-mono opacity-65 truncate">
                        {m.subtitle}
                      </div>
                    </div>
                    {active && <Check className="w-3.5 h-3.5 shrink-0 text-cyan-400" />}
                  </button>
                );
              })
            ) : (
              <div
                className="px-2.5 py-1.5 text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("models.noLocalInstalled")}
              </div>
            )}

            <div className="my-1 h-px bg-white/10" />

            <span
              className="px-2.5 pt-0.5 pb-0.5 text-[10px] font-mono uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              {t("models.externalGroup")}
            </span>

            {sttEndpoints.length > 0 ? (
              sttEndpoints.map((ep) => {
                const active = isEndpointMode && ep.id === settings.active_stt_endpoint_id;
                return (
                  <button
                    key={ep.id}
                    type="button"
                    onClick={() => void selectEndpoint(ep.id)}
                    className={clsx(
                      "w-full text-left rounded-xl px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 hover:bg-white/10",
                      active && "bg-emerald-500/15 text-emerald-300"
                    )}
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{ep.name}</div>
                      <div className="text-[10px] font-mono opacity-70 truncate">
                        {endpointProviderSubtitle(ep)}
                      </div>
                    </div>
                    {active && <Check className="w-3.5 h-3.5 shrink-0 text-emerald-400" />}
                  </button>
                );
              })
            ) : (
              <div
                className="px-2.5 py-1.5 text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("models.noExternalConfigured")}
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
};
