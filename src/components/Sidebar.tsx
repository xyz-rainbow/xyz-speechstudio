import React from "react";
import {
  AudioLines,
  BookOpen,
  Compass,
  Cpu,
  FileAudio,
  FilePenLine,
  Phone,
  Settings,
  Users,
  WandSparkles,
} from "lucide-react";
import { clsx } from "clsx";
import { useI18n } from "../i18n";
import type { AppTabId } from "../types/persona";
import { isPlannedWorkspace, WORKSPACE_PRIMARY_TABS, WORKSPACE_SECONDARY_TABS } from "../lib/workspaceNavigation";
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

const NAV_ICONS: Record<Exclude<AppTabId, "updates">, React.ComponentType<{ className?: string }>> = {
  synthesize: AudioLines,
  reader: BookOpen,
  live: Phone,
  editor: FilePenLine,
  crafter: WandSparkles,
  transcriber: FileAudio,
  profiles: Users,
  persona: Compass,
  models: Cpu,
  settings: Settings,
};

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
  const renderNavItem = (id: Exclude<AppTabId, "updates">) => {
    const Icon = NAV_ICONS[id];
    const active = activeTab === id;
    const label = t(`nav.${id}`);
    const planned = isPlannedWorkspace(id);
    const accessibleLabel = planned ? `${label} · ${t("plannedWorkspace.status")}` : label;
    return (
      <button
        key={id}
        type="button"
        title={collapsed || planned ? accessibleLabel : undefined}
        aria-label={accessibleLabel}
        aria-current={active ? "page" : undefined}
        onClick={() => onSelectTab(id)}
        className={clsx(
          "sidebar-variant-item group flex items-center rounded-xl border py-2 text-[13px] font-medium",
          active ? "is-current" : "is-idle"
        )}
      >
        <Icon className={clsx("w-4 h-4 shrink-0 transition-colors", active && "text-purple-400")} />
        <span className="sidebar-variant-label" aria-hidden="true">{label}</span>
        {planned && <span className="sidebar-variant-planned-dot ml-auto shrink-0 rounded-full" aria-hidden="true" />}
      </button>
    );
  };

  return (
    <aside className="sidebar-variant relative z-10 flex min-h-0 shrink-0 flex-col gap-2" data-collapsed={collapsed}>
      <button type="button" className="sidebar-variant-brand flex w-full min-w-0 shrink-0 items-center rounded-full px-2.5 py-2 text-left"
        onClick={toggleSidebar} title={collapseLabel} aria-label={t("app.name") + ": " + collapseLabel} aria-expanded={!collapsed} aria-controls="sidebar-variant-nav">
        <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full shrink-0"
          style={{background:"linear-gradient(135deg, #8752e6, #45bbdf)",boxShadow:"0 0 11px #8978fa99"}}/>
        <span className="sidebar-variant-label font-semibold text-[13px] tracking-tight" aria-hidden="true">{t("app.name")}</span>
      </button>

      <div className="sidebar-variant-panel flex min-h-0 min-w-0 flex-1 flex-col gap-2 rounded-[20px] p-2">
        <nav id="sidebar-variant-nav" className="sidebar-variant-nav flex min-h-0 flex-1 flex-col gap-2" aria-label={t("app.name")}>
          <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
            {WORKSPACE_PRIMARY_TABS.map(renderNavItem)}
          </div>
          <div className="flex shrink-0 flex-col gap-1 border-t pt-2" style={{ borderColor: "var(--border-glass)" }}>
            {WORKSPACE_SECONDARY_TABS.map(renderNavItem)}
          </div>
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
