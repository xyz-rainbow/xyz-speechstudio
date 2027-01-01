
import { useCallback, useEffect, useState } from "react";
import { Download, ExternalLink, Loader2, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import { useI18n } from "../i18n";
import { fetchLMStudioDownload, fetchLlmModels, fetchRuntimesStatus, fetchOllamaPulls, startLMStudioDownload, startOllamaPull, type LMStudioDownloadJob } from "../services/api";
import type { LlmProviderStatus, OllamaPullJob } from "../types";
import { CatalogModelCard } from "./CatalogModelCard";
import { StudioSelect } from "./StudioSelect";
import { activeOllamaPull, canStartOllamaPull } from "../utils/ollamaMarketplaceState";
import { OllamaCloudGrid, RunZoneChips, type CloudActions, type RunZone } from "./OllamaCloudGrid";

const release = "https://github.com/ollama/ollama/releases/latest";
const marketplace = "https://ollama.com/search";
const field = "min-w-0 rounded-full border border-[var(--border-glass)] bg-[var(--bg-input)] px-3 py-1.5 text-xs text-[var(--text-primary)]";
const button = "inline-flex items-center justify-center gap-1.5 rounded-full border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs text-[var(--accent-secondary)] disabled:opacity-40";

export function normalizeOllamaReference(input: string): string | null {
  let name = input.trim();
  if (name.includes("://")) {
    try {
      const url = new URL(name);
      if (url.origin !== "https://ollama.com" || url.username || url.password || url.search || url.hash) return null;
      const path = url.pathname.replace(/\/$/, "");
      name = path.startsWith("/library/") ? path.slice(9) : path.slice(1);
    } catch { return null; }
  }
  if (name.length > 180 || !/^(?:[a-z\d][a-z\d._-]*\/)?[a-z\d][a-z\d._-]*(?::[a-z\d][a-z\d._-]*)?$/i.test(name)) return null;
  return /(?:[:-])cloud$/i.test(name) ? null : name;
}

export function OllamaInstallLink({ href }: { href?: string }) {
  const { t } = useI18n();
  const url = href && href.startsWith(release + "/download/") ? href : release;
  return <a className={button} href={url} target="_blank" rel="noopener noreferrer"><Download className="h-3.5 w-3.5" />{t("models.ollamaDownloadApp")}</a>;
}

type Tag = "vision" | "embedding" | "thinking" | "tools";
type Placement = "local" | "cloud";
type OllamaVariant = { tag: string; size: string; context: string; availability: Placement };
type OllamaPick = { id: string; name: string; pulls: number; tags: Tag[]; variants: OllamaVariant[] };
const picks: OllamaPick[] = [
  {
    "id": "gemma4",
    "name": "Gemma 4",
    "pulls": 31800000,
    "tags": [
      "vision",
      "thinking",
      "tools"
    ],
    "variants": [
      {
        "tag": "e2b",
        "size": "4.6–7.5 GB",
        "context": "128K",
        "availability": "local"
      },
      {
        "tag": "e4b",
        "size": "6.6–9.5 GB",
        "context": "128K",
        "availability": "local"
      },
      {
        "tag": "12b",
        "size": "7.7–8.0 GB",
        "context": "256K",
        "availability": "local"
      },
      {
        "tag": "31b",
        "size": "19–20 GB",
        "context": "256K",
        "availability": "local"
      }
    ]
  },
  {
    "id": "qwen3",
    "name": "Qwen3",
    "pulls": 48600000,
    "tags": [
      "thinking",
      "tools"
    ],
    "variants": [
      {
        "tag": "0.6b",
        "size": "523 MB",
        "context": "40K",
        "availability": "local"
      },
      {
        "tag": "1.7b",
        "size": "1.4 GB",
        "context": "40K",
        "availability": "local"
      },
      {
        "tag": "4b",
        "size": "2.5 GB",
        "context": "256K",
        "availability": "local"
      },
      {
        "tag": "8b",
        "size": "5.2 GB",
        "context": "40K",
        "availability": "local"
      },
      {
        "tag": "14b",
        "size": "9.3 GB",
        "context": "40K",
        "availability": "local"
      }
    ]
  },
  {
    "id": "llama3.2",
    "name": "Llama 3.2",
    "pulls": 90100000,
    "tags": [
      "tools"
    ],
    "variants": [
      {
        "tag": "1b",
        "size": "1.3 GB",
        "context": "128K",
        "availability": "local"
      },
      {
        "tag": "3b",
        "size": "2.0 GB",
        "context": "128K",
        "availability": "local"
      }
    ]
  },
  {
    "id": "deepseek-r1",
    "name": "DeepSeek R1",
    "pulls": 96100000,
    "tags": [
      "thinking"
    ],
    "variants": [
      {
        "tag": "1.5b",
        "size": "1.1 GB",
        "context": "128K",
        "availability": "local"
      },
      {
        "tag": "7b",
        "size": "4.7 GB",
        "context": "128K",
        "availability": "local"
      },
      {
        "tag": "8b",
        "size": "5.2 GB",
        "context": "128K",
        "availability": "local"
      },
      {
        "tag": "14b",
        "size": "9.0 GB",
        "context": "128K",
        "availability": "local"
      }
    ]
  },
  {
    "id": "nomic-embed-text",
    "name": "Nomic Embed Text",
    "pulls": 101400000,
    "tags": [
      "embedding"
    ],
    "variants": [
      {
        "tag": "latest",
        "size": "274 MB",
        "context": "2K",
        "availability": "local"
      }
    ]
  },
  {
    "id": "qwen3-embedding",
    "name": "Qwen3 Embedding",
    "pulls": 5300000,
    "tags": [
      "embedding"
    ],
    "variants": [
      {
        "tag": "0.6b",
        "size": "639 MB",
        "context": "32K",
        "availability": "local"
      },
      {
        "tag": "4b",
        "size": "2.5 GB",
        "context": "40K",
        "availability": "local"
      },
      {
        "tag": "8b",
        "size": "4.7 GB",
        "context": "40K",
        "availability": "local"
      }
    ]
  }
];
const capabilities: Tag[] = ["vision", "embedding", "thinking", "tools"];
const badge = "inline-flex rounded-full border px-2 py-0.5 text-[10px] font-medium";
const tagStyle: Record<Tag | Placement, string> = {
  vision: "border-cyan-400/40 bg-cyan-500/15 text-cyan-200",
  embedding: "border-violet-400/45 bg-violet-500/15 text-violet-200",
  thinking: "border-amber-400/40 bg-amber-500/15 text-amber-200",
  tools: "border-sky-400/45 bg-sky-500/15 text-sky-200",
  local: "border-emerald-400/45 bg-emerald-500/15 text-emerald-200",
  cloud: "border-fuchsia-400/45 bg-fuchsia-500/15 text-fuchsia-200",
};

export function OllamaMarketplacePanel({ baseUrl, cloud }: { baseUrl: string; cloud?: CloudActions }) {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const [placement, setPlacement] = useState<RunZone>("all");
  const [selectedTags, setSelectedTags] = useState<Tag[]>([]);
  const [order, setOrder] = useState("recommended");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [model, setModel] = useState("");
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [job, setJob] = useState<OllamaPullJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inProgress = job?.status === "queued" || job?.status === "downloading";
  const [provider, setProvider] = useState<LlmProviderStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [detectionError, setDetectionError] = useState(false);
  const [installedIds, setInstalledIds] = useState<Set<string>>(new Set());
  const [pendingModel, setPendingModel] = useState("");
  const refreshProvider = useCallback(async () => {
    if (!baseUrl) return;
    setChecking(true); setDetectionError(false);
    try {
      const current = (await fetchRuntimesStatus(baseUrl)).llm_providers.ollama;
      setProvider(current);
      if (current.reachable) {
        const models = await fetchLlmModels(baseUrl,"ollama");
        setInstalledIds(new Set(models.map(m=>m.id.toLowerCase())));
      } else setInstalledIds(new Set());
    } catch { setDetectionError(true); setProvider(null); setInstalledIds(new Set()); }
    finally { setChecking(false); }
  },[baseUrl]);
  useEffect(()=>{
    void refreshProvider();
    if (!baseUrl) return;
    let active = true;
    void fetchOllamaPulls(baseUrl).then(jobs=>{
      if (active) setJob(activeOllamaPull(jobs));
    }).catch(()=>{});
    return ()=>{active=false};
  },[baseUrl,refreshProvider]);
  const canPull = canStartOllamaPull(baseUrl,provider,checking,busy,job);
  const localServer = (()=>{try {return ["localhost","127.0.0.1","[::1]"].includes(new URL(provider?.base_url ?? "").hostname)}catch{return false}})();
  useEffect(() => {
    if (!inProgress || !job?.job_id) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const next = (await fetchOllamaPulls(baseUrl)).find(item => item.job_id === job.job_id);
        if (active) {
          setJob(next ?? null);
          if(next?.status === "completed" || next?.status === "failed") void refreshProvider();
        }
      } catch (err) {
        if (active) { setJob(null); setError(err instanceof Error ? err.message : String(err)); }
      }
    }, 1200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [baseUrl, inProgress, job, refreshProvider]);
  async function pull(input: string) {
    const normalized = normalizeOllamaReference(input);
    if (!canPull || !normalized) return;
    setPendingModel(normalized); setBusy(true); setError(""); setJob(null);
    try { setJob(await startOllamaPull(baseUrl, normalized)); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); setPendingModel(""); }
  }
  const q = search.trim().toLowerCase();
  const results = picks.map(p => ({ ...p, variants: p.variants.filter(v => placement === "all" || placement === v.availability) }))
    .filter(p => p.variants.length && selectedTags.every(tag => p.tags.includes(tag)) &&
      [p.name, p.id, t("models.ollamaDescriptions." + p.id), ...p.tags.map(tag => t("models.ollamaTags." + tag)), ...p.variants.map(v => v.tag)].join(" ").toLowerCase().includes(q));
  if (order === "downloads") results.sort((a, b) => b.pulls - a.pulls);
  if (order === "name") results.sort((a, b) => a.name.localeCompare(b.name));
  const filterCount = selectedTags.length + (placement === "all" ? 0 : 1);
  return <section className="flex flex-col gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><p className="text-xs opacity-80">{t("models.ollamaMarketplaceHint")}</p>
        <p className="mt-1 text-[11px] opacity-65">{t("models.ollamaPullsSnapshot")} · 21/12/2026</p></div>
      <a href={marketplace} target="_blank" rel="noopener noreferrer" className={button}><ExternalLink className="h-3.5 w-3.5" />{t("models.ollamaBrowseOfficial")}</a>
    </div>
    <div className="relative" onKeyDown={e => { if (filtersOpen && e.key === "Escape") { e.stopPropagation(); setFiltersOpen(false); } }}>
      <button type="button" aria-label={t("models.ollamaFilterLabel")} aria-expanded={filtersOpen} aria-controls="ollama-hub-filters"
        onClick={() => setFiltersOpen(v => !v)} className="absolute inset-y-1 left-1 inline-flex items-center gap-1 rounded-full px-2 text-cyan-200 hover:bg-cyan-500/15">
        <SlidersHorizontal className="h-4 w-4" />{filterCount > 0 && <span className="text-[10px]">{filterCount}</span>}
      </button>
      <input className={field + " w-full pl-12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"} value={search} onChange={e => setSearch(e.target.value)} aria-label={t("models.searchModels")} placeholder={t("models.searchModels")} />
      {filtersOpen && <div id="ollama-hub-filters" className="absolute left-0 top-full z-40 mt-2 flex w-[min(100%,24rem)] flex-col gap-3 rounded-2xl border border-white/15 p-3 shadow-xl" style={{backgroundColor:"var(--bg-void, #10121b)"}}>
        <div className="flex items-center justify-between"><span className="text-xs font-semibold">{t("models.ollamaFilterLabel")}</span><button type="button" aria-label={t("models.cancel")} onClick={() => setFiltersOpen(false)}><X className="h-4 w-4" /></button></div>
        <div className="flex flex-wrap justify-center gap-2">{capabilities.map(tag => <button type="button" key={tag} aria-pressed={selectedTags.includes(tag)}
          onClick={() => setSelectedTags(tags => tags.includes(tag) ? tags.filter(x => x !== tag) : [...tags, tag])}
          className={badge + " " + tagStyle[tag] + (selectedTags.includes(tag) ? " ring-1 ring-current" : " opacity-70 hover:opacity-100")}>{t("models.ollamaTags." + tag)}</button>)}</div>
        <RunZoneChips value={placement} onChange={setPlacement} />
        <label className="flex flex-col gap-1 text-xs">{t("models.ollamaSort")}
          <StudioSelect appearance="compact" minMenuWidth={0} searchable={false} preferBelow value={order} onChange={setOrder}
            ariaLabel={t("models.ollamaSort")} options={[{value:"recommended",label:t("models.ollamaSortRecommended")},{value:"downloads",label:t("models.ollamaPulls")},{value:"name",label:t("models.ollamaSortName")}]} />
        </label>
        <div className="flex justify-end gap-2"><button type="button" className={field} onClick={() => { setSelectedTags([]); setPlacement("all"); setOrder("recommended"); }}>{t("models.ollamaClearFilters")}</button><button type="button" className={button} onClick={() => setFiltersOpen(false)}>{t("models.ollamaApplyFilters")}</button></div>
      </div>}
    </div>
    {placement !== "cloud" && <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs" style={{borderColor:"var(--border-glass)",backgroundColor:"var(--bg-input)"}}>
      <div className="flex min-w-0 flex-col gap-1">
        <span className={provider?.reachable ? "text-emerald-300" : "text-amber-300"}>{checking ? t("models.ollamaDetecting") : detectionError ? t("models.ollamaDetectionUnavailable") : provider?.reachable ? t("models.ollamaConnected") : provider?.installed ? t("models.ollamaStartApp") : t("models.ollamaNotDetected")}</span>
        {!provider?.reachable && provider?.installed && localServer && <code className="text-[11px] opacity-80">ollama serve</code>}
      </div>
      {!checking && !provider?.reachable && <div className="flex gap-2 flex-wrap">
        {provider && !provider.installed && <OllamaInstallLink href={provider.installer_url} />}
        <button type="button" className={button} onClick={()=>void refreshProvider()}><RefreshCw className="w-3 h-3" />{t("models.llmCheckConnection")}</button>
      </div>}
    </div>}
    {job && <div role={job.status==="failed"?"alert":"status"} className="rounded-xl border px-3 py-2 text-xs" style={{borderColor:"var(--border-glass)",backgroundColor:"var(--bg-input)"}}>{job.model} · {inProgress ? t("models.downloading") : job.status==="completed" ? t("models.installedBadge") : job.error || job.status}{inProgress && <progress className="mt-1 block w-full accent-cyan-400" max={100} value={job.total_bytes>0?job.progress:undefined}/>}</div>}
    {error && <p role="alert" className="rounded-xl border border-rose-500/30 p-2 text-xs text-rose-300">{error}</p>}
    {placement === "local" && results.length === 0 && <p className="text-xs opacity-70">{t("models.ollamaNoResults")}</p>}
    <div className="models-card-grid grid gap-3">
      {results.map(p => {
        const v = p.variants.find(v => v.tag === choice[p.id]) ?? p.variants[0];
        const source = "https://ollama.com/library/" + p.id;
        const ref = p.id + ":" + v.tag;
        const thisJob = job?.model === ref ? job : null;
        const isInstalled = installedIds.has(ref.toLowerCase()) || thisJob?.status === "completed";
        const approx = Math.round(p.pulls / 100000) / 10 + "M";
        return <CatalogModelCard key={p.id} style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}>
          <div className="flex items-start justify-between gap-2">
            <h4 className="text-sm font-semibold leading-tight" title={t("models.ollamaDescriptions." + p.id)}>{p.name}</h4>
            <a className="inline-flex shrink-0 items-center gap-1 text-[10px] text-cyan-300" href={source} target="_blank" rel="noopener noreferrer" title={t("models.ollamaPullsSnapshot")} aria-label={approx + " " + t("models.ollamaPulls")}>
              <Download className="h-3 w-3" />{approx}
            </a>
          </div>

          <div className="flex flex-wrap gap-1">{[...p.tags, ...new Set(p.variants.map(v => v.availability))].map(tag => <span key={tag} className={badge + " " + tagStyle[tag]}>{t("models.ollamaTags." + tag)}</span>)}</div>
          <StudioSelect appearance="compact" minMenuWidth={0} searchable={false} preferBelow value={v.tag}
            ariaLabel={t("models.ollamaVariant")} onChange={tag=>setChoice(prev=>({...prev,[p.id]:tag}))}
            options={p.variants.map(item=>({value:item.tag,label:p.id+":"+item.tag,statusColor:installedIds.has((p.id+":"+item.tag).toLowerCase())?"emerald":"muted",ariaLabel:p.id+":"+item.tag+(item.size?" · "+item.size:"")}))} />
          <div className="flex min-h-4 flex-wrap items-center justify-between gap-1 text-[10px] opacity-75"><span title={v.context ? v.context + " " + t("models.ollamaContext") : undefined}>{v.size || "—"}</span><a href={source + "/tags"} className="text-cyan-300 underline" target="_blank" rel="noopener noreferrer">{t("models.ollamaAllTags")}</a></div>
          <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
            {thisJob?.status === "queued" || thisJob?.status === "downloading" ? <span className="text-[10px] text-cyan-300">{t("models.downloading")} {thisJob.progress}%</span> : isInstalled ? <span className="text-[10px] text-emerald-300">● {t("models.installedBadge")}</span> : <span className="text-[10px] opacity-60">○ {t("voiceDesign.notInstalledShort")}</span>}
            <button type="button" className={button} disabled={!canPull} title={!provider?.reachable?t("models.ollamaStartApp"):undefined} onClick={()=>void pull(ref)}>
              {pendingModel===ref || (thisJob && inProgress) ? <Loader2 className="h-3.5 w-3.5 animate-spin" />:<Download className="h-3.5 w-3.5" />}{t("models.download")}
            </button>
          </div>
          {thisJob?.status==="failed" && <p role="alert" className="break-words text-[11px] text-rose-300">{thisJob.error}</p>}
          {thisJob && inProgress && <progress aria-label={t("models.downloading")} className="w-full accent-cyan-400" max={100} value={thisJob.total_bytes>0?thisJob.progress:undefined}/>}
        </CatalogModelCard>;
      })}
    </div>
    {placement !== "local" && cloud && <OllamaCloudGrid baseUrl={baseUrl} cloud={cloud} query={q} tags={selectedTags} />}
    {placement !== "cloud" && <form onSubmit={e => { e.preventDefault(); void pull(model); }} className="flex flex-wrap gap-2">
      <input className={field + " flex-1"} aria-label={t("models.ollamaVariantPlaceholder")} placeholder={t("models.ollamaVariantPlaceholder")} value={model} onChange={e => setModel(e.target.value)} />
      <button type="submit" className={button} disabled={!canPull || !normalizeOllamaReference(model)}>{t("models.download")}</button>
    </form>}
  </section>;
}

export function LMStudioDownloadPanel({ baseUrl, connected, onDone }: { baseUrl: string; connected: boolean; onDone: () => Promise<void> }) {
  const { t } = useI18n();
  const [model, setModel] = useState("");
  const [quant, setQuant] = useState("");
  const [pending, setPending] = useState(false);
  const [pollError, setPollError] = useState(false);
  const [job, setJob] = useState<LMStudioDownloadJob | null>(null);
  const [error, setError] = useState("");
  const downloading = job?.status === "downloading" || job?.status === "paused";
  const isHf = model.trim().startsWith("https://huggingface.co/");
  const id = job?.job_id;
  useEffect(() => {
    if (!downloading || !id || !baseUrl || pollError) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const next = await fetchLMStudioDownload(baseUrl, id);
        if (!active) return;
        setJob(next);
        if (next.status === "completed") void onDone();
      } catch (err) {
        if (active) { setPollError(true); setError(err instanceof Error ? err.message : String(err)); }
      }
    }, 1500);
    return () => { active = false; window.clearTimeout(timer); };
  }, [baseUrl, downloading, id, job, onDone, pollError]);
  async function submit() {
    if (!baseUrl || pending || downloading || !model.trim()) return;
    setPending(true); setError(""); setPollError(false);
    try {
      const j = await startLMStudioDownload(baseUrl, model.trim(), isHf ? quant.trim() || undefined : undefined);
      setJob(j);
      if (j.status === "completed" || j.status === "already_downloaded") void onDone();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setPending(false); }
  }
  return <div className="rounded-2xl border border-[var(--border-glass)] bg-[var(--bg-input)] p-3">
    <p className="mb-2 text-xs opacity-70">{t("models.lmNativeRequired")}</p>
    <form onSubmit={e => { e.preventDefault(); void submit(); }} className="flex flex-wrap gap-2">
      <input className={field + " flex-1"} value={model} onChange={e => setModel(e.target.value)} aria-label={t("models.lmDownloadModelLabel")} placeholder={t("models.lmDownloadModelLabel")} />
      {isHf && <input className={field} value={quant} onChange={e => setQuant(e.target.value)} placeholder={t("models.lmDownloadQuantLabel")} aria-label={t("models.lmDownloadQuantLabel")} />}
      <button type="submit" className={button} disabled={!connected || !model.trim() || pending || downloading}><Download className="h-3.5 w-3.5" />{t("models.lmDownloadFromProvider")}</button>
    </form>
    {job && <div className="mt-2 text-xs" role="status">{t(job.status === "failed" ? "models.lmDownloadFailed" : job.status === "paused" ? "models.lmDownloadPaused" : job.status === "downloading" ? "models.downloading" : "models.installedBadge")}
      {downloading && <progress className="block w-full" max={job.total_size_bytes || 100} value={job.total_size_bytes ? job.downloaded_bytes ?? 0 : undefined} />}
    </div>}
    {error && <p className="mt-2 text-xs text-rose-500" role="alert">{error}</p>}
    {pollError && <button type="button" className={button} onClick={() => { setError(""); setPollError(false); }}>{t("models.llmCheckConnection")}</button>}
  </div>;
}
