import React from "react";
import {
  AudioLines,
  Captions,
  Compass,
  Cpu,
  FileAudio,
  Phone,
  Settings,
  Users,
} from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../i18n";
import type { AppTabId } from "../types/persona";
import { UpdateBadge } from "./UpdateBadge";
import "./sidebarStudio.css";

interface SidebarProps {
  activeTab: AppTabId;
  collapsed: boolean;
  baseUrl: string;
  onSelectTab: (tab: AppTabId) => void;
  onToggleCollapse: () => void;
}

const NARROW_SIDEBAR_QUERY = "(max-width: 899px)";

const NAV_ITEMS: { id: AppTabId; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "synthesize", icon: AudioLines },
  { id: "live", icon: Phone },
  { id: "profiles", icon: Users },
  { id: "persona", icon: Compass },
  { id: "transcriber", icon: FileAudio },
  { id: "subtitles", icon: Captions },
  { id: "models", icon: Cpu },
  { id: "settings", icon: Settings },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  collapsed: wideCollapsed,
  baseUrl,
  onSelectTab,
  onToggleCollapse,
}) => {
  const { t } = useI18n();
  const [narrow, setNarrow] = React.useState(() =>
    typeof window !== "undefined" && window.matchMedia(NARROW_SIDEBAR_QUERY).matches
  );
  const [narrowOverride, setNarrowOverride] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    const query = window.matchMedia(NARROW_SIDEBAR_QUERY);
    const update = (event: MediaQueryListEvent) => {
      setNarrow(event.matches);
      setNarrowOverride(null);
    };
    setNarrow(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const collapsed = narrow ? (narrowOverride ?? true) : wideCollapsed;
  const toggleSidebar = () => {
    if (narrow) {
      setNarrowOverride(!collapsed);
    } else {
      onToggleCollapse();
    }
  };
  const collapseLabel = t(collapsed ? "nav.expand" : "nav.collapse");

  return (
    <aside className="sidebar-variant relative z-10 flex min-h-0 shrink-0 flex-col gap-2" data-collapsed={collapsed}>
      <button type="button" className="sidebar-variant-brand flex w-full min-w-0 shrink-0 items-center rounded-full px-2.5 py-2 text-left"
        onClick={toggleSidebar} title={collapseLabel} aria-label={t("app.name") + ": " + collapseLabel} aria-expanded={!collapsed} aria-controls="sidebar-variant-nav">
        <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full shrink-0"
          style={{background:"linear-gradient(135deg, #8752e6, #45bbdf)",boxShadow:"0 0 11px #8978fa99"}}/>
        <span className="sidebar-variant-label font-semibold text-[13px] tracking-tight" aria-hidden="true">{t("app.name")}</span>
      </button>

      <div className="sidebar-variant-panel flex min-h-0 min-w-0 flex-1 flex-col gap-2 rounded-[20px] p-2">
        <nav id="sidebar-variant-nav" className="sidebar-variant-nav flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto" aria-label={t("app.name")}>
          {NAV_ITEMS.map(({ id, icon: Icon }) => {
            const active = activeTab === id;
            const label = t(`nav.${id}`);
            return (
              <button
                key={id}
                type="button"
                title={collapsed ? label : undefined}
                aria-label={label}
                aria-current={active ? "page" : undefined}
                onClick={() => onSelectTab(id)}
                className={clsx(
                  "sidebar-variant-item group flex items-center rounded-xl border py-2 text-[13px] font-medium",
                  active ? "is-current" : "is-idle"
                )}
              >
                <Icon
                  className={clsx(
                    "w-4 h-4 shrink-0 transition-colors",
                    active && "text-purple-400"
                  )}
                />
                <span className="sidebar-variant-label" aria-hidden="true">{label}</span>
              </button>
            );
          })}
        </nav>
        <div className="shrink-0 pt-2">
          <UpdateBadge
            baseUrl={baseUrl}
            collapsed={collapsed}
            active={activeTab === "updates"}
            onOpen={() => onSelectTab("updates")}
          />
        </div>
      </div>
    </aside>
  );
};
