import type { CatalogModelEntry, DownloadJob, QuantOption, VramStatus } from "../types";

export interface TtsFamily { familyId: string; familyName: string; variants: CatalogModelEntry[]; }
export interface TtsFamilyChoice { variantId?: string; language?: string; quants?: Record<string, string>; }
const integrations = new Set(["loquendo-tts7", "xyz-ioquendo", "windows-sapi5"]);

export function groupTtsFamilies(catalog: readonly CatalogModelEntry[]): TtsFamily[] {
  const groups = new Map<string, TtsFamily>();
  for (const model of catalog) {
    if (model.kind !== "tts" || model.custom || integrations.has(model.id)) continue;
    const id = model.family_id || model.id;
    const group = groups.get(id);
    if (group) group.variants.push(model);
    else groups.set(id, {familyId: id, familyName: model.family_name || model.name, variants: [model]});
  }
  return [...groups.values()];
}

export function runningDownload(downloads: readonly DownloadJob[], modelId: string) {
  return downloads.find(job => job.model_id === modelId && (job.status === "queued" || job.status === "downloading"));
}

export function filterTtsFamilies(families: readonly TtsFamily[], query: string, mode: "all" | "installed", downloads: readonly DownloadJob[]) {
  const q = query.trim().toLowerCase();
  return families.filter(family => (
    (mode === "all" || family.variants.some(v => v.installed || runningDownload(downloads, v.id))) &&
    (!q || [family.familyName, ...family.variants.flatMap(v => [v.name, v.variant_label, v.repo_id])].some(value => value.toLowerCase().includes(q)))
  ));
}

export function quantInstalled(model: CatalogModelEntry, quant?: QuantOption): boolean {
  return model.installed && (quant ? model.installed_quants.includes(quant.id) : model.quants.length === 0);
}

export function resolveTtsSelection(family: TtsFamily, choice: TtsFamilyChoice, activeId: string, downloads: readonly DownloadJob[]) {
  const active = family.variants.find(v => activeId === v.id || v.quants.some(q => activeId === v.id + "-" + q.id));
  const selected = family.variants.find(v => v.id === choice.variantId);
  const variant = selected ?? active ?? family.variants.find(v => runningDownload(downloads, v.id)) ?? family.variants.find(v => v.installed) ?? family.variants[0];
  const job = runningDownload(downloads, variant.id);
  const quant = variant.quants.find(q => q.id === choice.quants?.[variant.id]) ??
    variant.quants.find(q => variant.installed_quants.includes(q.id) && activeId === variant.id + "-" + q.id) ??
    variant.quants.find(q => q.id === job?.quant) ??
    variant.quants.find(q => q.id === variant.installed_quant && variant.installed_quants.includes(q.id)) ??
    variant.quants.find(q => variant.installed_quants.includes(q.id)) ??
    variant.quants.find(q => q.recommended) ?? variant.quants[0];
  return {variant, quant, job, installed: quantInstalled(variant, quant)};
}

export function ttsVramFit(required: number | undefined, gpu: VramStatus | null) {
  if (!required || required <= 0 || !gpu?.available || gpu.total_mib <= 0) return "unknown";
  const capacity = Math.max(0, gpu.total_mib - 400);
  const free = Math.min(capacity, Math.max(0, gpu.free_mib - 400));
  if (required > capacity) return "exceeds";
  if (required > free) return "busy";
  return required > free * .85 ? "tight" : "fits";
}

export function canDownloadTts(model: CatalogModelEntry, quant?: QuantOption) {
  return !model.app_disabled && !model.custom && !!quant && !quantInstalled(model, quant) &&
    (model.runtime_supported || !!model.download_only) &&
    (model.capabilities?.quant_policy !== "post_quantize" || quant.files.length > 0) &&
    (quant.files.length > 0 || model.quants.some(q => q.files.length > 0));
}

/** Keep presentation short without changing catalog IDs. Preserve suffixes when stripping would make siblings ambiguous. */
export function compactVariantLabel<T extends {id:string; name:string; variant_label:string}>(model:T, variants: readonly T[]): string {
  const full = model.variant_label || model.name;
  const shorten = (name:string) => name.replace(/\s*\([^()]*\)\s*$/, "").trim() || name;
  const short = shorten(full);
  return variants.some(other => other.id !== model.id && shorten(other.variant_label || other.name) === short) ? full : short;
}
