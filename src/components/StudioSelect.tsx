import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
import { clsx } from "clsx";
import { compactSelectPlacement, filterCompactOptions, nextCompactOption } from "../utils/compactSelectPlacement";

export interface StudioSelectOption {
  value: string;
  label: string;
  subtitle?: string;
  compactLabel?: string;
  statusColor?: "emerald" | "cyan" | "amber" | "rose" | "muted";
  ariaLabel?: string;
  disabled?: boolean;
  group?: string;
}

interface StudioSelectProps {
  value: string;
  options: StudioSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
  minMenuWidth?: number;
  searchPlaceholder?: string;
  emptyLabel?: string;
  leadingIcon?: React.ReactNode;
  align?: "left" | "right";
  variant?: "pill" | "embedded";
  appearance?: "default" | "compact";
  alwaysSearch?: boolean;
  searchable?: boolean;
  popupOwner?: string;
  preferBelow?: boolean;
  ariaLabel?: string;
  renderOptionAction?: (option: StudioSelectOption) => React.ReactNode;
}

const DOT_CLASSES: Record<NonNullable<StudioSelectOption["statusColor"]>, string> = {
  emerald: "bg-emerald-400",
  cyan: "bg-cyan-400",
  amber: "bg-amber-400",
  rose: "bg-rose-400",
  muted: "bg-white/25",
};

export const StudioSelect: React.FC<StudioSelectProps> = ({
  value,
  options,
  onChange,
  placeholder = "—",
  disabled = false,
  className = "",
  triggerClassName = "",
  minMenuWidth = 220,
  searchPlaceholder = "Search...",
  emptyLabel = "—",
  leadingIcon,
  align = "left",
  variant = "pill",
  appearance = "default",
  alwaysSearch = false,
  searchable = true,
  popupOwner,
  preferBelow = false,
  ariaLabel,
  renderOptionAction,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const selected = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  const compact = appearance === "compact";
  const showSearch = searchable && (alwaysSearch || options.length > 6);

  const filtered = useMemo(() => {
    if (compact) return filterCompactOptions(options, query);
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.subtitle || "").toLowerCase().includes(q) ||
        opt.value.toLowerCase().includes(q)
    );
  }, [options, query, compact]);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const idx = filtered.findIndex((o) => o.value === value && !o.disabled);
    setHighlighted(idx >= 0 ? idx : Math.max(0, filtered.findIndex((o) => !o.disabled)));
    if (showSearch) {
      const raf = requestAnimationFrame(() => searchRef.current?.focus());
      return () => cancelAnimationFrame(raf);
    }
  }, [open, showSearch]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      // A focused secondary action must retain its own keyboard activation.
      if (renderOptionAction && ev.key === "Enter" && (ev.target as HTMLElement)?.closest?.("[data-studio-select-action]")) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        if (compact) ev.stopImmediatePropagation();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        if (!filtered.length) return;
        setHighlighted((prev) => {
          if (compact) return nextCompactOption(filtered, prev, 1);
          let next = prev;
          for (let i = 0; i < filtered.length; i++) {
            next = (next + 1) % filtered.length;
            if (!filtered[next].disabled) return next;
          }
          return prev;
        });
        return;
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        if (!filtered.length) return;
        setHighlighted((prev) => {
          if (compact) return nextCompactOption(filtered, prev, -1);
          let next = prev;
          for (let i = 0; i < filtered.length; i++) {
            next = (next - 1 + filtered.length) % filtered.length;
            if (!filtered[next].disabled) return next;
          }
          return prev;
        });
        return;
      }
      if (ev.key === "Enter") {
        const pick = filtered[highlighted];
        if (pick && !pick.disabled) {
          ev.preventDefault();
          onChange(pick.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown, compact);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown, compact);
    };
  }, [open, filtered, highlighted, onChange, renderOptionAction, compact]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    let observer: ResizeObserver | null = null;
    const update = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const pad = 8;
      const gap = 6;
      const maxCap = 320;
      const availW = Math.max(0, window.innerWidth - pad * 2);
      const compactPos = compact ? compactSelectPlacement(rect, window.innerWidth, window.innerHeight, minMenuWidth, align, preferBelow) : null;
      const width = compactPos?.width ?? Math.round(Math.min(Math.max(rect.width, minMenuWidth), Math.min(360, availW)));
      const below = window.innerHeight - rect.bottom - pad;
      const above = rect.top - pad;
      const openUp = below < 180 && above > below;
      const maxHeight = compactPos?.maxHeight ?? Math.round(Math.max(96, Math.min(maxCap, (openUp ? above : below) - gap)));

      const el = menuRef.current;
      if (el) {
        el.style.width = `${width}px`;
        el.style.maxHeight = `${maxHeight}px`;
      }
      const measured = el?.offsetHeight ?? maxHeight;
      const used = Math.min(measured, maxHeight);
      const rawLeft = align === "right" ? rect.right - width : rect.left;
      const left = compactPos?.left ?? Math.round(Math.max(pad, Math.min(rawLeft, window.innerWidth - width - pad)));
      const top = compactPos ? compactPos.top(used) : Math.round(openUp ? Math.max(pad, rect.top - gap - used) : rect.bottom + gap);
      setPos((prev) =>
        prev && prev.top === top && prev.left === left && prev.width === width && prev.maxHeight === maxHeight
          ? prev
          : { top, left, width, maxHeight }
      );
    };

    const attach = () => {
      const el = menuRef.current;
      if (!el || observer || typeof ResizeObserver === "undefined") return;
      observer = new ResizeObserver(() => update());
      observer.observe(el);
    };

    update();
    attach();
    const raf = requestAnimationFrame(() => {
      update();
      attach();
    });
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, align, minMenuWidth, filtered.length, compact, preferBelow]);

  const grouped = useMemo(() => {
    const sections: Array<{ label: string; items: Array<{ opt: StudioSelectOption; index: number }> }> = [];
    filtered.forEach((opt, index) => {
      const g = opt.group || "";
      const last = sections[sections.length - 1];
      if (!last || last.label !== g) {
        sections.push({ label: g, items: [{ opt, index }] });
      } else {
        last.items.push({ opt, index });
      }
    });
    return sections;
  }, [filtered]);

  return (
    <div className={clsx("relative", className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className={clsx(
          "inline-flex items-center justify-between gap-2 text-xs transition-colors duration-150",
          variant === "pill" && (compact ? "h-8 w-full rounded-xl border px-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400" : "h-9 w-full rounded-full border px-3"),
          variant === "embedded" && "h-full w-full px-3",
          disabled && "opacity-35 pointer-events-none",
          triggerClassName
        )}
        style={
          variant === "pill"
            ? {
                backgroundColor: "var(--bg-input)",
                borderColor: open ? "var(--border-neon)" : "var(--border-glass)",
                color: "var(--text-primary)",
              }
            : { color: "var(--text-primary)" }
        }
      >
        <span className="flex items-center gap-2 min-w-0">
          {leadingIcon && <span className="shrink-0 opacity-75">{leadingIcon}</span>}
          {selected?.statusColor && (
            <span className={clsx("w-1.5 h-1.5 rounded-full shrink-0", DOT_CLASSES[selected.statusColor])} />
          )}
          <span className="truncate font-medium">
            {selected ? selected.compactLabel ?? selected.label : placeholder}
          </span>
        </span>
        <ChevronDown
          className={clsx(
            "w-3.5 h-3.5 shrink-0 opacity-60 transition-transform duration-150",
            open && "rotate-180 opacity-100"
          )}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef} data-studio-select-owner={popupOwner}
            className={clsx("fixed z-[9999] flex flex-col overflow-hidden border backdrop-blur-xl shadow-2xl transition-opacity duration-150", compact ? "rounded-xl p-1" : "rounded-2xl")}
            style={{
              top: pos?.top ?? 0,
              left: pos?.left ?? 0,
              width: pos?.width,
              maxHeight: pos?.maxHeight,
              visibility: pos ? "visible" : "hidden",
              backgroundColor: compact ? "var(--bg-filter-menu, var(--bg-elevated))" : "var(--bg-elevated)",
              borderColor: "var(--border-glass)",
              boxShadow: "var(--glow-card)",
            }}
          >
            {showSearch && (
              <div className={clsx("flex items-center gap-2", compact ? "rounded-xl border px-2 py-1.5 focus-within:ring-2 focus-within:ring-cyan-400" : "px-3 py-2 border-b")} style={{ borderColor: "var(--border-glass)", ...(compact ? {backgroundColor:"var(--bg-input)"} : {}) }}>
                <Search className="w-3.5 h-3.5 opacity-50 shrink-0" />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setHighlighted(compact ? filterCompactOptions(options, e.target.value).findIndex(opt => !opt.disabled) : 0);
                  }}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  className="w-full bg-transparent text-xs outline-none placeholder:opacity-45"
                  style={{ color: "var(--text-primary)" }}
                />
              </div>
            )}
            <div className="overflow-y-auto p-1.5 flex flex-col gap-0.5">
              {filtered.length === 0 ? (
                <div className="px-2.5 py-2 text-xs text-center" style={{ color: "var(--text-muted)" }}>
                  {emptyLabel}
                </div>
              ) : (
                grouped.map((section, sIdx) => (
                  <React.Fragment key={`${section.label}-${sIdx}`}>
                    {section.label && (
                      <div
                        className="px-2.5 pt-1.5 pb-0.5 text-[10px] font-mono uppercase tracking-wider"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {section.label}
                      </div>
                    )}
                    {section.items.map(({ opt, index }) => {
                      const isSel = opt.value === value;
                      const isHl = index === highlighted;
                      const action = renderOptionAction?.(opt);
                      const option = (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={isSel}
                          title={compact ? opt.ariaLabel ?? opt.label : undefined} aria-label={opt.ariaLabel}
                          disabled={opt.disabled}
                          onMouseEnter={() => setHighlighted(index)}
                          onClick={() => {
                            if (opt.disabled) return;
                            onChange(opt.value);
                            setOpen(false);
                            if (compact) triggerRef.current?.focus();
                          }}
                          className={clsx(
                            "w-full text-left px-2.5 py-1.5 flex items-center justify-between gap-2 transition-colors", compact ? "min-w-0 rounded-lg" : "rounded-xl",
                            opt.disabled && "opacity-35 pointer-events-none",
                            isSel && "bg-purple-500/15",
                            !isSel && isHl && "bg-white/10"
                          )}
                          style={{ color: "var(--text-primary)" }}
                        >
                          <div className="min-w-0 flex flex-col gap-0.5">
                            <div className="flex items-center gap-1.5 min-w-0">
                              {opt.statusColor && (
                                <span
                                  className={clsx(
                                    "w-1.5 h-1.5 rounded-full shrink-0",
                                    DOT_CLASSES[opt.statusColor]
                                  )}
                                />
                              )}
                              <span className={clsx("text-xs font-medium", compact ? "break-words" : "truncate")}>{opt.label}</span>
                            </div>
                            {opt.subtitle && (
                              <span
                                className="text-[10px] font-mono truncate pl-3"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {opt.subtitle}
                              </span>
                            )}
                          </div>
                          {isSel && <Check className="w-3.5 h-3.5 shrink-0 text-cyan-400" />}
                        </button>
                      );
                      return action ? <div key={opt.value} className="flex items-center gap-1 min-w-0">{option}<div data-studio-select-action className="shrink-0">{action}</div></div> : option;
                    })}
                  </React.Fragment>
                ))
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
