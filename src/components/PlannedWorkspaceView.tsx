import { BookOpen, FilePenLine, WandSparkles } from "lucide-react";
import { useI18n } from "../i18n";
import type { PlannedWorkspaceTab } from "../lib/workspaceNavigation";
import { GlassCard } from "./GlassCard";

const ICONS = {
  reader: BookOpen,
  editor: FilePenLine,
  crafter: WandSparkles,
};

export function PlannedWorkspaceView({ workspace }: { workspace: PlannedWorkspaceTab }) {
  const { t } = useI18n();
  const Icon = ICONS[workspace];
  return (
    <div className="flex flex-1 min-h-0 items-center justify-center overflow-y-auto p-3">
      <GlassCard translucent className="flex w-full max-w-xl flex-col items-center gap-4 p-6 text-center">
        <span className="rounded-2xl border border-purple-400/35 bg-purple-500/10 p-4 text-purple-400">
          <Icon className="h-8 w-8" aria-hidden="true" />
        </span>
        <div className="flex flex-col items-center gap-2">
          <span className="rounded-full border border-amber-400/40 bg-amber-500/10 px-2.5 py-1 text-xs font-medium"
                style={{ color: "var(--text-primary)" }}>
            {t("plannedWorkspace.status")}
          </span>
          <h2 className="text-lg font-semibold">{t(`nav.${workspace}`)}</h2>
          <p className="max-w-sm text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {t(`plannedWorkspace.${workspace}`)}
          </p>
          <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
            {t("plannedWorkspace.unavailable")}
          </p>
        </div>
      </GlassCard>
    </div>
  );
}
