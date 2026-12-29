import type { CatalogModelEntry, VramStatus } from "../types";
import type { StudioSelectOption } from "../components/StudioSelect";

export function liveFit(required: number, gpu: VramStatus | null) {
  if (!gpu?.available || !gpu.total_mib || !required) return "unknown";
  // Match plan_call's session reserve and allow for other applications.
  const capacity = Math.max(0, gpu.total_mib - 640);
  const budget = Math.min(capacity, Math.max(0, gpu.free_mib - 640));
  if (required > capacity) return "exceeds";
  if (required > budget) return "busy";
  return required > budget * 0.85 ? "tight" : "fits";
}

const colors = {
  fits: "emerald", tight: "amber", busy: "amber", exceeds: "rose", unknown: "muted",
} as const;

export function liveQuantOptions(
  model: CatalogModelEntry | undefined, gpu: VramStatus | null, t: (key: string) => string
): StudioSelectOption[] {
  return (model?.quants ?? []).map(q => {
    const fit = liveFit(q.vram_mib, gpu);
    const installed = model?.installed_quants.includes(q.id);
    const size = q.disk_mb < 1024 ? q.disk_mb + " MiB" : (q.disk_mb / 1024).toFixed(1) + " GiB";
    return {
      value: q.id,
      compactLabel: q.id,
      label: q.id + (installed ? " ✓" : "") + " · " + t("live.gpuFit." + fit)
        + (q.speech_quality_warning ? " ⚠" : q.recommended ? " ★" : ""),
      subtitle: size + " ↓  ·  VRAM ≈ " + (q.vram_mib ? (q.vram_mib / 1024).toFixed(1) + " GiB" : "—"),
      statusColor: colors[fit],
    };
  });
}
