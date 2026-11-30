import type { CatalogModelEntry } from "../types";

export interface LocalSttOption {
  id: string;
  baseId: string;
  name: string;
  subtitle: string;
}

/** Same option list as Transcriber / SttModelSelector: every installed, runtime-supported STT with compute quants expanded. */
export function buildLocalSttOptions(catalog: CatalogModelEntry[]): LocalSttOption[] {
  const localModels = catalog.filter((m) => m.kind === "stt" && m.installed && m.runtime_supported);
  return localModels.flatMap((m) => {
    const computeQuants = m.quants.filter((q) => Boolean(q.compute_type));
    if (computeQuants.length > 1) {
      return computeQuants.map((q) => ({
        id: `${m.id}-${q.id}`,
        baseId: m.id,
        name: `${m.name} · ${q.id}`,
        subtitle: `${q.label} · ~${q.vram_mib} MB`,
      }));
    }
    const quantBadge = m.installed_quant || m.quants[0]?.id || m.engine;
    return [
      {
        id: m.id,
        baseId: m.id,
        name: m.installed_quant ? `${m.name} · ${m.installed_quant}` : m.name,
        subtitle: `${quantBadge} · ~${m.vram_mib} MB`,
      },
    ];
  });
}
