import React, { useState } from "react";
import { createPortal } from "react-dom";
import { clsx } from "clsx";
import { Download, ExternalLink, Loader2, Play, Power, Trash2, X } from "lucide-react";
import { useI18n } from "../i18n";
import type { CatalogModelEntry, DownloadJob, VramStatus, InstallMode } from "../types";
import { canDownloadTts, compactVariantLabel, quantInstalled, resolveTtsSelection, ttsVramFit, type TtsFamily, type TtsFamilyChoice } from "../utils/ttsModelFamilies";
import { startModelDownload, cancelModelDownload, uninstallLanguagePack } from "../services/api";
import { StudioSelect } from "./StudioSelect";
import { CatalogModelCard, ttsModelAccentKey } from "./CatalogModelCard";
import { GlassCard } from "./GlassCard";
import { ModelLanguagesPill } from "./ModelLanguagesPill";

interface Props {
  family: TtsFamily;
  choice: TtsFamilyChoice;
  onChoice: (choice: TtsFamilyChoice) => void;
  baseUrl: string;
  downloads: DownloadJob[];
  vram: VramStatus | null;
  activeModelId: string;
  installedLanguages: Record<string, string[]>;
  onInstalledLanguagesChange: (languages: Record<string, string[]>) => void;
  onRefresh: () => Promise<void>;
  onLoad: (entry: CatalogModelEntry, quantId?: string) => Promise<void>;
  onEject: (family: string) => Promise<void>;
  loadedWorker: (entry: CatalogModelEntry, quantId?: string) => string | undefined;
  onRemove: (entry: CatalogModelEntry, quantId?: string) => void;
  onRuntime: (entry: CatalogModelEntry, runtime: "crispasr" | "python") => Promise<void>;
  runtimeNotice?: (entry: CatalogModelEntry) => React.ReactNode;
  onError: (error: string | null) => void;
  busy: boolean;
}

const fitClass = {
  fits: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  tight: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  busy: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  exceeds: "border-rose-500/40 bg-rose-500/10 text-rose-300",
  unknown: "border-white/15 bg-white/5 text-current opacity-65",
};
const sizeLabel = (mb: number | undefined) => !mb || mb <= 0 ? "-" : mb >= 1024 ? (mb / 1024).toFixed(1) + " GB" : mb + " MB";

export function TtsModelFamilyCard({family, choice, onChoice, baseUrl, downloads, vram, activeModelId, installedLanguages,
  onInstalledLanguagesChange, onRefresh, onLoad, onEject, loadedWorker, onRemove, onRuntime, runtimeNotice, onError, busy}: Props) {
  const { t, lang } = useI18n();
  const [pending, setPending] = useState(false);
  const [removeLanguage, setRemoveLanguage] = useState<string | null>(null);
  const {variant, quant, job, installed} = resolveTtsSelection(family, choice, activeModelId, downloads);
  const mode: InstallMode = variant.capabilities?.install_mode ?? "shared_weights";
  const languages = [...new Set(mode === "per_language_checkpoint" ? family.variants.flatMap(v => v.capabilities?.languages ?? []) : variant.capabilities?.languages ?? [])];
  const readyLanguages = new Set([...(installedLanguages[family.familyId] ?? []), ...family.variants.filter(v => v.installed).flatMap(v => v.capabilities?.languages ?? [])]);
  const activeLanguage = languages.includes(choice.language ?? "") ? choice.language! : (variant.capabilities?.languages ?? [])[0] ?? languages[0] ?? "";
  const languageLabel = (code: string) => { try { return new Intl.DisplayNames([lang], {type:"language",fallback:"none"}).of(code) ?? code; } catch { return code; } };
  const shared = mode === "shared_weights";
  const fit = ttsVramFit(quant?.vram_mib ?? variant.vram_mib, vram);
  const required = quant?.vram_mib ?? variant.vram_mib;
  const fitLabel = t("live.gpuFit." + fit) + (required > 0 ? " · ~" + sizeLabel(required) + " VRAM" : "");
  const selectedQuant = quant?.id;
  const running = installed ? loadedWorker(variant, selectedQuant) : undefined;
  const locked = busy || pending || !baseUrl;
  const runtimes = variant.available_runtimes ?? [];
  const quantLabel = quant?.compute_type ? t("models.computeTypeLabel") : variant.capabilities?.quant_policy === "post_quantize" ? t("models.postQuantLabel") : variant.engine === "piper" ? t("models.voiceQualityLabel") : t("models.quantization");
  const buttonClass = "h-8 min-w-0 inline-flex items-center justify-center gap-1 rounded-xl border px-2 text-xs font-medium disabled:opacity-40";
  const buttonStyle = {borderColor:"var(--border-glass)",backgroundColor:"var(--bg-elevated)"};
  const perform = async (work: () => Promise<void>) => {
    if (locked) return;
    setPending(true); onError(null);
    try { await work(); } catch (e) { onError(e instanceof Error ? e.message : String(e)); }
    finally { setPending(false); }
  };
  const selectLanguage = (language: string) => {
    const next = mode === "per_language_checkpoint" ? family.variants.find(v => v.capabilities?.languages?.includes(language)) : undefined;
    onChoice({...choice, language, variantId: next?.id ?? variant.id});
  };

  return <CatalogModelCard className="tts-family-card flex flex-col gap-2" accentKey={ttsModelAccentKey(family.familyId)}
    style={{backgroundColor:"var(--bg-input)",borderColor: installed ? "rgba(16,185,129,0.45)" : "var(--border-glass)"}}>
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0 flex items-center gap-1">
        <span className="text-sm font-semibold leading-snug break-words" title={variant.description}>{family.familyName}</span>
        {variant.license_url?.startsWith("https://") && <a className="shrink-0 opacity-60 hover:opacity-100" href={variant.license_url} target="_blank" rel="noopener noreferrer" title={t("models.modelLicense")} aria-label={t("models.modelLicense")}><ExternalLink className="w-3 h-3" /></a>}
      </div>
      <span tabIndex={0} title={fitLabel} aria-label={fitLabel} className={clsx("shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-mono flex items-center gap-1",fitClass[fit])}><span className="w-1.5 h-1.5 rounded-full bg-current" />{required > 0 ? "~" + sizeLabel(required) : "VRAM —"}</span>
    </div>
    <ModelLanguagesPill languages={languages} />
    {!shared && languages.length > 0 && <StudioSelect appearance="compact" minMenuWidth={0} alwaysSearch preferBelow className="w-full max-w-[135px]"
      value={activeLanguage} onChange={selectLanguage}
      ariaLabel={t("models.languages")} searchPlaceholder={t("synthesize.searchLanguage")} emptyLabel={t("synthesize.noSearchResults")}
      options={languages.map(code => ({value:code,label:languageLabel(code),compactLabel:languageLabel(code),
        statusColor:shared ? undefined : readyLanguages.has(code) ? "emerald" : "muted",
        ariaLabel:languageLabel(code) + (shared ? "" : " · " + (readyLanguages.has(code) ? t("models.installedBadge") : t("voiceDesign.notInstalledShort")))}))}
      renderOptionAction={shared ? undefined : (opt) => readyLanguages.has(opt.value) ? <button type="button" className="p-1 text-rose-300 hover:bg-rose-500/10 rounded" aria-label={t("models.removeLanguage")} title={t("models.removeLanguage")} onClick={()=>setRemoveLanguage(opt.value)}><Trash2 className="w-3 h-3" /></button> : null}
      disabled={locked} />}
    <div className={clsx("grid gap-1.5",family.variants.length > 1 && mode !== "per_language_checkpoint" ? "grid-cols-[minmax(0,1fr)_minmax(5.5rem,0.42fr)]" : "grid-cols-1")}>
      {family.variants.length > 1 && mode !== "per_language_checkpoint" && <StudioSelect appearance="compact" minMenuWidth={0} searchable={false} preferBelow
        value={variant.id} onChange={id => onChoice({...choice,variantId:id,language:undefined})} disabled={locked}
        ariaLabel={t("models.variant")} searchPlaceholder={t("models.searchModels")} emptyLabel={t("synthesize.noSearchResults")}
        options={family.variants.map(v => ({value:v.id,label:compactVariantLabel(v,family.variants), statusColor:v.installed ? "emerald" : "muted", ariaLabel:(v.variant_label || v.name) + " · " + (v.installed ? t("models.installedBadge") : t("voiceDesign.notInstalledShort"))}))} />}
      {variant.quants.length > 0 && <StudioSelect appearance="compact" minMenuWidth={0} searchable={false} preferBelow
        value={selectedQuant ?? ""} onChange={id => onChoice({...choice,variantId:variant.id,quants:{...choice.quants,[variant.id]:id}})} disabled={locked}
        ariaLabel={quantLabel} searchPlaceholder={t("models.search")} emptyLabel={t("synthesize.noSearchResults")}
        options={variant.quants.map(q => ({value:q.id,label:q.id,statusColor:quantInstalled(variant,q) ? "emerald" : "muted",
          ariaLabel:q.label + " · " + (quantInstalled(variant,q) ? t("models.installedBadge") : t("voiceDesign.notInstalledShort"))}))} />}
    </div>
    <div className="flex items-center justify-between flex-wrap gap-1 text-[10px] font-mono" style={{color:"var(--text-muted)"}}>
      <span title={t("models.quantHint")}>{sizeLabel(quant?.disk_mb || (installed ? variant.disk_mb : undefined))}</span>
      {variant.external && <span className="text-amber-300">{t("models.externalBadge")}</span>}
      {runtimes.length > 1 && <div className="flex items-center gap-1">
        {runtimes.filter(rt => rt === "crispasr" || rt === "python").map(rt => {
          const selected = (variant.active_runtime || runtimes[0]) === rt;
          return <button type="button" key={rt} disabled={locked || selected || !installed} onClick={()=>void perform(()=>onRuntime(variant, rt as "crispasr"|"python"))} aria-pressed={selected}
            className={clsx("rounded-full px-1.5 py-0.5 border text-[10px]",selected ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-200" : "border-white/10 opacity-70")}>{rt === "crispasr" ? "CrispASR" : "Python"}</button>;
        })}
      </div>}
    </div>
    {variant.capabilities?.quant_policy === "post_quantize" && quant && !quant.files.length && <span className="text-[10px] text-amber-300">{t("models.postQuantUnavailable")}</span>}
    {!variant.runtime_supported && <div className="text-[10px] text-amber-300">{runtimeNotice?.(variant) ?? t(variant.download_only ? "models.runtimeRequired" : "models.runtimeUnavailable")}</div>}
    {job ? <div className="mt-auto flex flex-col gap-1.5 pt-1">
      <div className="flex items-center justify-between text-[10px] font-mono"><span className="text-cyan-300">{t("models.downloading")} · {job.quant}</span><span>{job.progress}%</span></div>
      <div className="h-1.5 rounded-full bg-white/10 overflow-hidden"><div className="h-full bg-gradient-to-r from-cyan-400 to-purple-500" style={{width:Math.max(0, Math.min(100, job.progress))+"%"}} /></div>
      <button type="button" className={buttonClass + " text-rose-300"} style={buttonStyle} disabled={locked} onClick={()=>void perform(async()=>{await cancelModelDownload(baseUrl,job.job_id);await onRefresh()})}><X className="w-3 h-3" />{t("models.cancel")}</button>
    </div> : <div className="mt-auto flex items-center flex-wrap gap-1.5 pt-1">
      <span className={clsx("flex-1 min-w-0 text-[10px] font-mono flex items-center gap-1",installed ? "text-emerald-300" : "opacity-65")}><span className="w-1.5 h-1.5 rounded-full bg-current shrink-0" />{installed ? t(variant.download_only ? "models.weightsDownloaded" : "models.installedBadge") : t("voiceDesign.notInstalledShort")}</span>
      {installed ? <>
        {variant.runtime_supported && !variant.download_only && <button type="button" className={buttonClass + " text-cyan-200"} style={buttonStyle} disabled={locked || !!running} onClick={()=>void perform(()=>onLoad(variant,selectedQuant))}><Play className="w-3 h-3" />{t("models.load")}</button>}
        {running && <button type="button" className={buttonClass + " text-rose-300"} style={buttonStyle} disabled={locked} title={t("models.eject")} aria-label={t("models.eject")} onClick={()=>void perform(()=>onEject(running))}><Power className="w-3 h-3" /></button>}
        {variant.removable && !quant?.compute_type && <button type="button" className={buttonClass + " text-rose-300"} style={buttonStyle} disabled={locked} onClick={()=>onRemove(variant, quant?.files.length ? selectedQuant : undefined)}><Trash2 className="w-3 h-3" />{t("models.remove")}</button>}
      </> : <button type="button" className={buttonClass + " text-cyan-200"} style={buttonStyle} disabled={locked || !canDownloadTts(variant,quant)} onClick={()=>void perform(async()=>{if (!canDownloadTts(variant,quant)) return; await startModelDownload(baseUrl,variant.id,selectedQuant);await onRefresh()})}>{pending ? <Loader2 className="w-3 h-3 animate-spin" />:<Download className="w-3 h-3" />}{t(variant.download_only ? "models.downloadWeights" : "models.download")}</button>}
    </div>}
    {removeLanguage && createPortal(<div role="dialog" aria-modal="true" className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <GlassCard className="w-full max-w-sm p-4 flex flex-col gap-3">
        <h3 className="text-sm font-semibold">{t("models.removeLanguage")}</h3><p className="text-xs">{t("models.removeLanguageConfirm")} ({languageLabel(removeLanguage)})</p>
        <div className="flex justify-end gap-2"><button type="button" className={buttonClass} style={buttonStyle} onClick={()=>setRemoveLanguage(null)}>{t("models.cancel")}</button>
          <button type="button" className={buttonClass + " text-rose-300"} style={buttonStyle} disabled={locked} onClick={()=>void perform(async()=>{if(mode==="shared_weights") return;const res=await uninstallLanguagePack(baseUrl,family.familyId,removeLanguage,mode);onInstalledLanguagesChange(res.installed_languages);await onRefresh();setRemoveLanguage(null)})}>{t("models.confirmRemoveLanguage")}</button></div>
      </GlassCard>
    </div>,document.body)}
  </CatalogModelCard>;
}
