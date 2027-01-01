import { OllamaMarketplacePanel } from "./ProviderModelDownloads";
import { OllamaCloudGrid, RunZoneChips, useOllamaCloudCatalog, type RunZone } from "./OllamaCloudGrid";
import { WindowsSapiAvailabilityControl } from "./WindowsSapiAvailabilityControl";
import { createPortal } from "react-dom";
import { refreshSapi5Voices, type HubSearchFilters } from "../services/api";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  File as FileIcon,
  FolderOpen,
  Loader2,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { clsx } from "clsx";

import {
  cancelModelDownload,
  importLocalModel,
  inspectModelUrl,
  installModelFromUrl,
  searchModelHub,
  startModelDownload,
  uninstallLanguagePack,
} from "../services/api";
import { pickFile, pickFolder } from "../services/fileDialog";
import type {
  CatalogModelEntry,
  DownloadJob,
  HfInspectResponse,
  HubModelSummary,
  InstallMode,
  ModelKind,
  VramStatus,
} from "../types";
import { GlassCard } from "./GlassCard";
import { CatalogModelCard } from "./CatalogModelCard";
import { groupTtsFamilies, compactVariantLabel, type TtsFamily } from "../utils/ttsModelFamilies";
import { StudioSelect } from "./StudioSelect";
import { ModelLanguagesPill } from "./ModelLanguagesPill";
import { LoquendoInstallControl } from "./LoquendoInstallControl";
import { XyzIoquendoInstallControl } from "./XyzIoquendoInstallControl";

interface ModelHubModalProps {
  renderTtsFamily: (family: TtsFamily) => React.ReactNode;
  translate: (key: string) => string;
  open: boolean;
  kind: ModelKind;
  opensOllama?: boolean;
  onApplyOllamaCloud?: (model: string) => Promise<void>;
  activeOllamaModel?: string;
  baseUrl: string;
  catalog: CatalogModelEntry[];
  downloads: DownloadJob[];
  vram: VramStatus | null;
  installedLanguages?: Record<string, string[]>;
  onClose: () => void;
  onRefreshCatalog: () => Promise<void>;
  onActiveTtsModelChange: (activeTtsModel: string) => void;
  onRequestRemove: (entry: CatalogModelEntry, quantId?: string) => void;
  onActivateQuant: (modelId: string, quantId: string) => Promise<void>;
  activeModelId: string;
  onInstalledLanguagesChange?: (next: Record<string, string[]>) => void;
}

interface FamilyGroup {
  familyId: string;
  familyName: string;
  variants: CatalogModelEntry[];
}

function formatDiskSize(mb: number): string {
  if (!mb || mb <= 0) return "—";
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
}

function formatVramSize(mib: number): string {
  if (!mib || mib <= 0) return "—";
  return mib >= 1024 ? `~${(mib / 1024).toFixed(1)} GB` : `~${mib} MB`;
}

function installModeHintKey(mode: InstallMode): string {
  if (mode === "per_language_checkpoint") return "models.installModePerLanguage";
  if (mode === "voices_pack") return "models.installModeVoices";
  return "models.installModeShared";
}

function familyLanguages(variants: CatalogModelEntry[]): string[] {
  const set = new Set<string>();
  for (const v of variants) {
    for (const lang of v.capabilities?.languages ?? []) set.add(lang);
  }
  return Array.from(set);
}

function variantForLanguage(
  variants: CatalogModelEntry[],
  language: string | undefined,
): CatalogModelEntry {
  if (language) {
    const match = variants.find((v) => (v.capabilities?.languages ?? []).includes(language));
    if (match) return match;
  }
  return variants[0];
}

export const ModelHubModal: React.FC<ModelHubModalProps> = ({
  renderTtsFamily,
  open,
  kind,
  opensOllama = false,
  onApplyOllamaCloud,
  activeOllamaModel,
  baseUrl,
  catalog,
  downloads,
  vram,
  installedLanguages = {},
  onClose,
  onRefreshCatalog,
  onActiveTtsModelChange,
  translate,
  onRequestRemove,
  onActivateQuant,
  activeModelId,
  onInstalledLanguagesChange,
}) => {
  const t = translate;
  const [tab, setTab] = useState<"featured" | "hub" | "import">("featured");
  const [hubProvider, setHubProvider] = useState<"huggingface" | "ollama">("huggingface");
  const [error, setError] = useState<string | null>(null);
  const [langChoice, setLangChoice] = useState<Record<string, string>>({});
  const [pendingLangRemove, setPendingLangRemove] = useState<{
    familyId: string;
    language: string;
    mode: InstallMode;
  } | null>(null);

  // Featured state
  const [featuredPage, setFeaturedPage] = useState(1);
  const [featuredZone, setFeaturedZone] = useState<RunZone>("all");
  const cloudData = useOllamaCloudCatalog(baseUrl, open && kind === "llm" && !!onApplyOllamaCloud);
  const cloud = onApplyOllamaCloud ? { data: cloudData, apply: onApplyOllamaCloud, active: activeOllamaModel } : undefined;
  const [variantChoice, setVariantChoice] = useState<Record<string, string>>({});
  const [quantChoice, setQuantChoice] = useState<Record<string, string>>({});
  const [installingId, setInstallingId] = useState<string | null>(null);

  // Hub Search state
  const [hubQuery, setHubQuery] = useState("");
  const [hubSubmittedQuery, setHubSubmittedQuery] = useState("");
  const [hubReadyOnly, setHubReadyOnly] = useState(true);
  const [hubFiltersOpen, setHubFiltersOpen] = useState(false);
  const filtersAnchor = useRef<HTMLButtonElement>(null);
  const filtersIsland = useRef<HTMLDivElement>(null);
  const [filtersPosition, setFiltersPosition] = useState({ left: 12, top: 12, width: 420, maxHeight: 400 });
  useEffect(() => {
    if (!hubFiltersOpen || !open || tab !== "hub") return;
    function update() {
      const rect = filtersAnchor.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(460, window.innerWidth - 24);
      const below = window.innerHeight - rect.bottom - 14;
      const above = rect.top - 20;
      const flip = below < 250 && above > below;
      const maxHeight = Math.max(100, Math.min(410, flip ? above : below));
      setFiltersPosition({ left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
        top: flip ? rect.top - Math.min(maxHeight, filtersIsland.current?.scrollHeight ?? maxHeight) - 6 : rect.bottom + 6,
        width, maxHeight });
    }
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !filtersIsland.current?.contains(event.target) && !filtersAnchor.current?.contains(event.target)) {
        setHubFiltersOpen(false);
      }
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setHubFiltersOpen(false);
      filtersAnchor.current?.focus();
    }
    update();
    const frame = requestAnimationFrame(() => { update(); filtersIsland.current?.querySelector<HTMLElement>("select, input")?.focus(); });
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [hubFiltersOpen, open, tab]);
  const emptyHubFilters = useRef<HubSearchFilters>({}).current;
  const [hubFilterDraft, setHubFilterDraft] = useState<HubSearchFilters>(emptyHubFilters);
  const [hubFilters, setHubFilters] = useState<HubSearchFilters>(emptyHubFilters);
  const hubSearchSequence = useRef(0);
  const activeHubFilterCount = Object.values(hubFilters).filter(value => value?.trim()).length;
  const [hubPage, setHubPage] = useState(1);
  const [hubLoading, setHubLoading] = useState(false);
  const [hubItems, setHubItems] = useState<HubModelSummary[]>([]);
  const [hubHasMore, setHubHasMore] = useState(false);
  const [gpuCandidateLimit, setGpuCandidateLimit] = useState<number | null>(null);
  const [hubInspecting, setHubInspecting] = useState(false);

  // Shared URL inspect preview (used by both Hub click and Import URL)
  const [inspectPreview, setInspectPreview] = useState<HfInspectResponse | null>(null);
  const [inspectName, setInspectName] = useState("");
  const [inspectFiles, setInspectFiles] = useState<string[]>([]);
  const [convertToGguf, setConvertToGguf] = useState(false);
  const [installingUrl, setInstallingUrl] = useState(false);

  // Import tab state
  const [importUrl, setImportUrl] = useState("");
  const [urlInspecting, setUrlInspecting] = useState(false);
  const [localPath, setLocalPath] = useState("");
  const [localName, setLocalName] = useState("");
  const [importingLocal, setImportingLocal] = useState(false);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    setHubProvider(opensOllama ? "ollama" : "huggingface");
    setTab(opensOllama ? "hub" : "featured");
    setHubFiltersOpen(false);
    setFeaturedPage(1);
    setFeaturedZone("all");
    setHubPage(1);
    setInspectPreview(null);
    setConvertToGguf(false);
    setError(null);
  }, [open, kind, opensOllama]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const loadHub = async (query: string, page: number, readyOnly: boolean) => {
    if (!baseUrl) return;
    const request = ++hubSearchSequence.current;
    setHubLoading(true);
    setError(null);
    try {
      const res = await searchModelHub(baseUrl, kind, query, page, 12, readyOnly, hubFilters);
      if (request !== hubSearchSequence.current) return;
      setHubItems(res.items);
      setHubHasMore(res.has_more);
      setGpuCandidateLimit(res.gpu_candidate_limit ?? null);
    } catch (err) {
      if (request === hubSearchSequence.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (request === hubSearchSequence.current) setHubLoading(false);
    }
  };

  useEffect(() => {
    if (!open || tab !== "hub" || (kind === "llm" && hubProvider === "ollama")) return;
    void loadHub(hubSubmittedQuery, hubPage, hubReadyOnly);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab, kind, hubPage, hubSubmittedQuery, hubReadyOnly, hubFilters, hubProvider]);

  const integrations = kind === "tts" ? catalog.filter(m =>
    ["loquendo-tts7", "xyz-ioquendo", "windows-sapi5"].includes(m.id)) : [];
  const [rescanningSystemVoices, setRescanningSystemVoices] = useState(false);
  async function rescanSystemVoices() {
    setRescanningSystemVoices(true);
    setError(null);
    try {
      await refreshSapi5Voices(baseUrl);
      await onRefreshCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRescanningSystemVoices(false);
    }
  }
  const families: FamilyGroup[] = useMemo(() => {
    if (kind === "tts") return groupTtsFamilies(catalog);
    const map = new Map<string, FamilyGroup>();
    for (const m of catalog) {
      if (m.kind !== kind || m.custom || ["loquendo-tts7", "xyz-ioquendo", "windows-sapi5"].includes(m.id)) continue;
      const fid = kind === "live" ? m.id : m.family_id || m.id;
      const existing = map.get(fid);
      if (existing) {
        existing.variants.push(m);
      } else {
        map.set(fid, {
          familyId: fid,
          familyName: m.family_name || m.name,
          variants: [m],
        });
      }
    }
    return Array.from(map.values());
  }, [catalog, kind]);

  const llmRefs = [
    { id: "gemma-4-e2b-it", name: "Gemma 4 E2B", detail: "Q4_0", href: "https://gemma.ai/deployment/llamacpp/" },
    { id: "gemma-4-e4b-it", name: "Gemma 4 E4B", detail: "Q4_0", href: "https://gemma.ai/deployment/llamacpp/" },
    { id: "deepseek-r1-distill-qwen-7b", name: "DeepSeek R1 Distill Qwen 7B", detail: "Q4_K_M · 4.68 GB", href: "https://huggingface.co/bartowski/DeepSeek-R1-Distill-Qwen-7B-GGUF" },
    { id: "qwen4-35b-a3b", name: "Qwen4-35B-A3B", detail: "GGUF · MoE", href: "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF" },
    { id: "llama-4-scout", name: "Llama 4 Scout", detail: "Meta · MoE", href: "https://ai.meta.com/blog/llama-4-multimodal-intelligence/" },
  ];
  const availableIds = new Set(families.flatMap(family => family.variants.map(variant => variant.id)));
  const featuredRows = [
    ...families.map(family => ({ family } as const)),
    ...(kind === "llm" ? llmRefs.filter(ref => !availableIds.has(ref.id)).map(ref => ({ ref } as const)) : []),
  ];
  if (kind === "llm" && vram?.available) {
    const budget = Math.max(0, vram.free_mib - 400);
    const capacity = Math.max(0, vram.total_mib - 400);
    const score = (row: typeof featuredRows[number]) => {
      if ("ref" in row) return 1;
      const sizes = row.family.variants.flatMap(v => v.quants.map(q => q.vram_mib));
      if (sizes.length && sizes.every(size => size > capacity)) return 2;
      const fits = row.family.variants.some(v => v.runtime_supported && v.quants.some(q => q.vram_mib > 0 && q.vram_mib <= budget));
      return fits ? 0 : 1;
    };
    featuredRows.sort((a, b) => score(a) - score(b));
  }
  const PAGE_SIZE = kind === "llm" ? 12 : 4;
  const totalFeaturedPages = Math.max(1, Math.ceil(featuredRows.length / PAGE_SIZE));
  const safeFeaturedPage = Math.min(featuredPage, totalFeaturedPages);
  const pagedFamilies = featuredRows.slice((safeFeaturedPage - 1) * PAGE_SIZE, safeFeaturedPage * PAGE_SIZE);
  const featuredCardClass = "rounded-2xl border p-3.5 flex flex-col gap-2.5";

  if (!open) return null;

  const activeJobFor = (modelId: string) =>
    downloads.find(
      (d) => d.model_id === modelId && (d.status === "queued" || d.status === "downloading")
    );

  const runInspectUrl = async (target: string) => {
    if (!baseUrl || !target.trim()) return;
    setError(null);
    setConvertToGguf(false);
    const res = await inspectModelUrl(baseUrl, target.trim());
    setInspectPreview(res);
    setInspectName(res.suggested_name);
    const defaults = res.files
      .filter(
        (f) => f.recommended || f.filename.endsWith(".json") || f.filename.endsWith(".txt")
      )
      .map((f) => f.filename);
    setInspectFiles(defaults.length ? defaults : res.files.slice(0, 4).map((f) => f.filename));
  };

  const handleInstallInspected = async () => {
    if (!baseUrl || !inspectPreview || inspectFiles.length === 0) return;
    const hasSelectedGguf = inspectFiles.some((f) => f.toLowerCase().endsWith(".gguf"));
    const readyNow = Boolean(inspectPreview.crispasr_ready) || hasSelectedGguf;
    if (!readyNow && !(convertToGguf && inspectPreview.can_convert_gguf)) {
      setError(inspectPreview.crispasr_reason || t("models.notReadyReason"));
      return;
    }
    setInstallingUrl(true);
    setError(null);
    try {
      const directUrls: Record<string, string> = {};
      for (const f of inspectPreview.files) {
        if (f.download_url && inspectFiles.includes(f.filename)) {
          directUrls[f.filename] = f.download_url;
        }
      }
      await installModelFromUrl(baseUrl, {
        source: inspectPreview.source,
        repo_id: inspectPreview.repo_id,
        name: inspectName.trim() || inspectPreview.suggested_name,
        kind,
        files: inspectFiles,
        direct_urls: directUrls,
        crispasr_ready: readyNow,
        crispasr_backend: inspectPreview.crispasr_backend ?? null,
        convert_to_gguf: !readyNow && convertToGguf,
        convert_script: inspectPreview.convert_script ?? null,
      });
      await onRefreshCatalog();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingUrl(false);
    }
  };

  const pickLocal = async (directory: boolean) => {
    setError(null);
    try {
      const selected = directory ? await pickFolder() : await pickFile();
      if (selected) {
        setLocalPath(selected);
        if (!localName.trim()) {
          const base = selected.split(/[\\/]/).filter(Boolean).pop() || "";
          setLocalName(base.replace(/\.[^.]+$/, ""));
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportLocal = async () => {
    if (!baseUrl || !localPath.trim()) return;
    setImportingLocal(true);
    setError(null);
    try {
      const fallbackName =
        localPath.trim().split(/[\\/]/).filter(Boolean).pop()?.replace(/\.[^.]+$/, "") ||
        "local-model";
      await importLocalModel(baseUrl, {
        source_path: localPath.trim(),
        name: localName.trim() || fallbackName,
        kind,
      });
      await onRefreshCatalog();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingLocal(false);
    }
  };

  const renderInspectPanel = (onBack?: () => void) => {
    if (!inspectPreview) return null;
    const hasSelectedGguf = inspectFiles.some((f) => f.toLowerCase().endsWith(".gguf"));
    const readyNow = Boolean(inspectPreview.crispasr_ready) || hasSelectedGguf;
    const canInstallNow =
      inspectFiles.length > 0 &&
      !installingUrl &&
      (readyNow || (convertToGguf && Boolean(inspectPreview.can_convert_gguf)));

    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs hover:border-cyan-400/50"
              style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              {t("models.backToResults")}
            </button>
          )}
          <div className="flex items-center gap-2 ml-auto min-w-0">
            <span className="text-[11px] font-mono truncate" style={{ color: "var(--text-muted)" }}>
              {inspectPreview.source.toUpperCase()} · {inspectPreview.repo_id}
            </span>
            <span
              className={clsx(
                "rounded-full px-2 py-0.5 text-[10px] font-mono font-semibold border shrink-0",
                readyNow
                  ? "bg-emerald-500/20 text-emerald-300 border-emerald-400/50"
                  : "bg-rose-500/20 text-rose-300 border-rose-400/50"
              )}
            >
              {readyNow ? t("models.crispReady") : t("models.crispNotReady")}
            </span>
          </div>
        </div>

        {!readyNow && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex flex-col gap-2">
            <span>{inspectPreview.crispasr_reason || t("models.notReadyReason")}</span>
            {inspectPreview.can_convert_gguf && inspectPreview.convert_script && (
              <label className="inline-flex items-center gap-2 text-[11px] font-mono text-amber-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={convertToGguf}
                  onChange={(e) => setConvertToGguf(e.target.checked)}
                />
                <span>
                  {t("models.convertGgufOption")} ({inspectPreview.convert_script})
                </span>
              </label>
            )}
          </div>
        )}

        <div className="flex flex-col gap-1">
          <span className="text-[10px] font-mono" style={{ color: "var(--text-muted)" }}>
            {t("models.modelName")}
          </span>
          <input
            value={inspectName}
            onChange={(e) => setInspectName(e.target.value)}
            className="rounded-xl border px-2.5 py-1.5 text-xs outline-none"
            style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
          />
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-[10px] font-mono" style={{ color: "var(--text-muted)" }}>
            {t("models.selectFiles")}
          </span>
          <div
            className="max-h-48 overflow-y-auto rounded-xl border p-2 flex flex-col gap-1"
            style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
          >
            {inspectPreview.files.map((f) => {
              const checked = inspectFiles.includes(f.filename);
              const fitBadge =
                f.vram_fit === "optimal"
                  ? { label: t("models.vramOptimal"), cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35" }
                  : f.vram_fit === "tight"
                    ? { label: t("models.vramTight"), cls: "bg-amber-500/15 text-amber-300 border-amber-500/35" }
                    : f.vram_fit === "cpu_only"
                      ? { label: t("models.vramCpuOnly"), cls: "bg-rose-500/15 text-rose-300 border-rose-500/35" }
                      : null;
              return (
                <label
                  key={f.filename}
                  className="flex items-center justify-between gap-2 text-xs font-mono cursor-pointer py-0.5"
                >
                  <span className="flex items-center gap-2 min-w-0 truncate">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setInspectFiles((prev) =>
                          checked ? prev.filter((x) => x !== f.filename) : [...prev, f.filename]
                        )
                      }
                    />
                    <span className="truncate">{f.filename}</span>
                    {f.quant_label && (
                      <span className="shrink-0 rounded-full px-1.5 py-0.2 text-[9px] border border-cyan-500/35 bg-cyan-500/10 text-cyan-300">
                        {f.quant_label}
                      </span>
                    )}
                    {fitBadge && (
                      <span className={clsx("shrink-0 rounded-full px-1.5 py-0.2 text-[9px] border", fitBadge.cls)}>
                        {fitBadge.label}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 opacity-70">{f.size_mb} MB</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={!canInstallNow}
            onClick={handleInstallInspected}
            className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/60 bg-cyan-500/20 px-3.5 py-1.5 text-xs font-semibold text-cyan-200 disabled:opacity-40"
          >
            {installingUrl ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            {t("models.installSelected")}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label={
        kind === "tts"
          ? t("models.ttsSection")
          : kind === "stt"
            ? t("models.sttSection")
            : kind === "live"
              ? t("models.tabLive")
              : t("models.tabLlm")
      }
    >
      <GlassCard className="w-full max-w-3xl max-h-[88vh] p-4 flex flex-col gap-3 overflow-hidden">
        {/* Header */}
        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-b border-white/10 pb-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          <div className="col-start-1 row-start-1 flex min-w-0 items-center gap-2.5">
            <Sparkles className="h-4 w-4 shrink-0 text-cyan-400" aria-hidden="true" />
            <h3 className="truncate text-sm font-semibold">
              {kind === "tts"
                ? t("models.ttsSection")
                : kind === "stt"
                  ? t("models.sttSection")
                  : kind === "live"
                    ? t("models.tabLive")
                    : t("models.tabLlm")}
            </h3>
          </div>
          <div className="col-span-2 row-start-2 flex flex-wrap items-center justify-center gap-1.5 sm:col-span-1 sm:col-start-2 sm:row-start-1">
          {(
            [
              { id: "featured", label: t("models.tabFeatured") },
              { id: "hub", label: t("models.tabHub") },
              { id: "import", label: t("models.tabImport") },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              aria-pressed={tab === item.id}
              type="button"
              onClick={() => {
                setTab(item.id);
                setInspectPreview(null);
                setError(null);
              }}
              className={clsx(
                "rounded-full px-3.5 py-1 text-xs font-medium border transition-colors",
                tab === item.id
                  ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-200"
                  : "border-transparent opacity-70 hover:opacity-100"
              )}
            >
              {item.label}
            </button>
          ))}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("models.cancel")}
            className="col-start-2 row-start-1 justify-self-end rounded-lg p-1 opacity-70 hover:opacity-100 sm:col-start-3"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300 shrink-0">
            {error}
          </div>
        )}

        {/* Body */}
        <div className="models-catalog flex-1 min-h-0 overflow-y-auto pr-1 flex flex-col gap-3">
          {tab === "featured" && (
            <>
              {kind === "llm" && <RunZoneChips value={featuredZone} onChange={setFeaturedZone} />}
              {featuredZone !== "cloud" && <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {pagedFamilies.map((row) => {
                  if ("ref" in row) {
                    const { ref } = row;
                    return (
                      <article key={ref.id} className={featuredCardClass}
                        style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}>
                        <div className="text-sm font-semibold">{ref.name}</div>
                        <p className="text-[11px] leading-snug" style={{ color: "var(--text-secondary)" }}>{t("models.runtimeUnavailable")}</p>
                        <span className="text-[10px] font-mono" style={{ color: "var(--text-muted)" }}>{t("models.quantization")}</span>
                        <div className="rounded-xl border px-3 py-1.5 text-xs font-mono" style={{ borderColor: "var(--border-glass)" }}>{ref.detail}</div>
                        <a href={ref.href} target="_blank" rel="noopener noreferrer"
                          className="mt-auto inline-flex items-center justify-center rounded-xl border px-3 py-1.5 text-xs font-medium text-cyan-200 hover:border-cyan-400/60"
                          style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-elevated)" }}>{t("models.communitySource")}</a>
                      </article>
                    );
                  }
                  const fam = row.family;
                  if (kind === "tts") return renderTtsFamily(fam);
                  const installMode =
                    fam.variants[0]?.capabilities?.install_mode ?? "shared_weights";
                  const langs = familyLanguages(fam.variants);
                  const selectedLang =
                    langChoice[fam.familyId] ||
                    langs.find((l) =>
                      fam.variants.some(
                        (v) =>
                          (v.capabilities?.languages ?? []).includes(l) && v.installed,
                      ),
                    ) ||
                    langs[0];
                  const chosenVarId = variantChoice[fam.familyId];
                  const variant = chosenVarId
                    ? fam.variants.find((v) => v.id === chosenVarId) ||
                      variantForLanguage(fam.variants, selectedLang)
                    : variantForLanguage(fam.variants, selectedLang);
                  const recQuant =
                    variant.quants.find((q) => q.recommended) || variant.quants[0];
                  const explicitChoice = variant.kind === "live" && variant.download_only && variant.quants.length > 1;
                  const chosenQId = quantChoice[variant.id] || (explicitChoice ? "" : recQuant?.id || "");
                  const quant = variant.quants.find(q => q.id === chosenQId) ?? (explicitChoice ? undefined : recQuant);
                  const isComputeMode = Boolean(quant?.compute_type);
                  const isPostQuantUnavailable =
                    variant.capabilities?.quant_policy === "post_quantize" &&
                    !!quant &&
                    quant.files.length === 0;
                  const quantHeading = isComputeMode
                    ? t("models.computeTypeLabel")
                    : variant.capabilities?.quant_policy === "post_quantize"
                      ? t("models.postQuantLabel")
                      : variant.engine === "piper"
                        ? t("models.voiceQualityLabel")
                        : t("models.quantization");
                  const canSwitchVariant =
                    isComputeMode ||
                    [
                      "qwen",
                      "chatterbox",
                      "chatterbox-turbo",
                      "indextts",
                      "cosyvoice3-tts",
                      "orpheus",
                      "omnivoice",
                      "voxcpm2-tts",
                      "kokoro",
                      "piper",
                      "kitten",
                    ].includes(variant.engine);
                  const activeJob = activeJobFor(variant.id);
                  const fitKnown = Boolean(vram?.available && quant && quant.vram_mib > 0);
                  const fitsVram = fitKnown && !!quant && !!vram && quant.vram_mib <= vram.total_mib - 400;
                  const readyLangs = new Set<string>([
                    ...(installedLanguages[fam.familyId] ?? []),
                    ...fam.variants
                      .filter((v) => v.installed)
                      .flatMap((v) => v.capabilities?.languages ?? []),
                  ]);
                  const showLangTrash =
                    installMode === "per_language_checkpoint" ||
                    installMode === "voices_pack";

                  return (
                    <CatalogModelCard
                      key={fam.familyId}

                      className={featuredCardClass}
                      style={{
                        borderColor: variant.installed
                          ? "rgba(16,185,129,0.45)"
                          : "var(--border-glass)",
                        backgroundColor: "var(--bg-input)",
                      }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold">{fam.variants.length === 1 ? variant.name : fam.familyName}</div>
                          <p
                            className="text-[11px] leading-snug mt-0.5"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {variant.description}
                          </p>
                          <p
                            className="text-[10px] mt-1"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {t(installModeHintKey(installMode))}
                          </p>
                        </div>
                        {!variant.runtime_supported && (
                          <span className="rounded-full px-2 py-0.5 text-[10px] font-mono bg-amber-500/15 text-amber-300 border border-amber-500/35 shrink-0">
                            {t(variant.download_only ? "models.runtimeRequired" : "models.phase4")}
                          </span>
                        )}
                      </div>

                      <ModelLanguagesPill languages={installMode === "shared_weights" ? variant.capabilities?.languages : langs} />
                      {installMode !== "shared_weights" && langs.length > 0 && (
                        <div className="flex flex-col gap-1.5">
                          <span
                            className="text-[10px] font-mono"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {t("models.languages")}
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {langs.map((lang) => {
                              const active = selectedLang === lang;
                              const ready = readyLangs.has(lang);
                              return (
                                <div key={lang} className="inline-flex items-center gap-0.5">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setLangChoice((prev) => ({
                                        ...prev,
                                        [fam.familyId]: lang,
                                      }));
                                      if (installMode === "per_language_checkpoint") {
                                        const next = variantForLanguage(fam.variants, lang);
                                        setVariantChoice((prev) => ({
                                          ...prev,
                                          [fam.familyId]: next.id,
                                        }));
                                      }
                                    }}
                                    className={clsx(
                                      "rounded-lg border px-2 py-0.5 text-[10px] font-mono uppercase",
                                      active && "border-cyan-400/60 text-cyan-200",
                                      ready && !active && "border-emerald-500/40 text-emerald-300",
                                    )}
                                    style={{
                                      borderColor: active
                                        ? undefined
                                        : "var(--border-glass)",
                                      backgroundColor: "var(--bg-elevated)",
                                      color: active ? undefined : "var(--text-secondary)",
                                    }}
                                  >
                                    {lang}
                                  </button>
                                  {showLangTrash && ready && (
                                    <button
                                      type="button"
                                      title={t("models.removeLanguage")}
                                      aria-label={t("models.removeLanguage")}
                                      onClick={() =>
                                        setPendingLangRemove({
                                          familyId: fam.familyId,
                                          language: lang,
                                          mode: installMode,
                                        })
                                      }
                                      className="rounded-md p-0.5 text-rose-400/70 hover:text-rose-300 hover:bg-rose-500/10"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {fam.variants.length > 1 &&
                          installMode !== "per_language_checkpoint" && (
                          <div className="flex flex-col gap-1">
                            <span
                              className="text-[10px] font-mono"
                              style={{ color: "var(--text-muted)" }}
                            >
                              {t("models.variant")}
                            </span>
                            {kind === "stt" ? <StudioSelect appearance="compact" minMenuWidth={0} searchable={false} preferBelow
                              value={variant.id}
                              onChange={id => setVariantChoice(prev => ({...prev,[fam.familyId]:id}))}
                              ariaLabel={t("models.variant")}
                              options={fam.variants.map(v => ({value:v.id,label:compactVariantLabel(v,fam.variants),statusColor:v.installed ? "emerald" : "muted",ariaLabel:(v.variant_label || v.name) + " · " + (v.installed ? t("models.installedBadge") : t("voiceDesign.notInstalledShort"))}))}
                            /> : <select
                              value={variant.id}
                              onChange={(e) =>
                                setVariantChoice((prev) => ({
                                  ...prev,
                                  [fam.familyId]: e.target.value,
                                }))
                              }
                              className="rounded-xl border px-2 py-1 text-xs outline-none"
                              style={{
                                borderColor: "var(--border-glass)",
                                backgroundColor: "var(--bg-elevated)",
                                color: "var(--text-primary)",
                              }}
                            >
                              {fam.variants.map((v) => (
                                <option key={v.id} value={v.id}>
                                  {v.variant_label || v.name}
                                </option>
                              ))}
                            </select>}
                          </div>
                        )}

                        <div
                          className={clsx(
                            "flex flex-col gap-1",
                            (fam.variants.length <= 1 ||
                              installMode === "per_language_checkpoint") &&
                              "sm:col-span-2"
                          )}
                        >
                          <span
                            className="text-[10px] font-mono"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {quantHeading}
                          </span>
                          {kind === "stt" ? <StudioSelect appearance="compact" minMenuWidth={0} searchable={false} preferBelow
                            value={chosenQId}
                            onChange={id => setQuantChoice(prev => ({...prev,[variant.id]:id}))}
                            ariaLabel={quantHeading}
                            options={variant.quants.map(q => ({value:q.id,label:q.id,statusColor:variant.installed_quants.includes(q.id) ? "emerald" : "muted",ariaLabel:q.label + " · " + (variant.installed_quants.includes(q.id) ? t("models.installedBadge") : t("voiceDesign.notInstalledShort"))}))}
                            placeholder={quantHeading}
                          /> : <select
                            value={chosenQId}
                            onChange={(e) =>
                              setQuantChoice((prev) => ({
                                ...prev,
                                [variant.id]: e.target.value,
                              }))
                            }
                            className="rounded-xl border px-2 py-1 text-xs font-mono outline-none"
                            style={{
                              borderColor: "var(--border-glass)",
                              backgroundColor: "var(--bg-elevated)",
                              color: "var(--text-primary)",
                            }}
                          >
                            {explicitChoice && <option value="" disabled>{t("models.quantization")}</option>}
                            {variant.quants.map((q) => (
                              <option key={q.id} value={q.id}>
                                {q.label} · {formatDiskSize(q.disk_mb)} ·{" "}
                                {q.vram_mib > 0 ? formatVramSize(q.vram_mib) + " VRAM" : "—"}
                              </option>
                            ))}
                          </select>}
                          {isPostQuantUnavailable && (
                            <span className="text-[10px] text-amber-300/90">
                              {t("models.postQuantUnavailable")}
                            </span>
                          )}
                          {!variant.runtime_supported && (
                            <span className="text-[10px] text-amber-300/90">
                              {t(variant.download_only ? "models.runtimeRequired" : "models.runtimeUnavailable")}
                            </span>
                          )}
                        </div>
                      </div>

                      {quant && (
                        <div className="flex items-center justify-between text-[10px] font-mono">
                          <span className={fitsVram ? "text-emerald-300" : "text-amber-300"}>
                            {!fitKnown ? t("live.gpuFit.unknown") : fitsVram ? t("models.fitsVram") : t("models.tightVram")}
                          </span>
                          <span style={{ color: "var(--text-muted)" }}>
                            {formatDiskSize(quant.disk_mb)} · {quant.vram_mib > 0 ? formatVramSize(quant.vram_mib) + " VRAM" : "—"}
                          </span>
                        </div>
                      )}

                      {variant.license_url?.startsWith("https://") && <a href={variant.license_url} target="_blank" rel="noopener noreferrer" className="text-xs text-cyan-300 underline">{t("models.modelLicense")}</a>}
                      {variant.id === "xyz-ioquendo" ? (
                        <XyzIoquendoInstallControl baseUrl={baseUrl} onRefresh={onRefreshCatalog} />
                      ) : variant.id === "loquendo-tts7" ? (
                        <LoquendoInstallControl baseUrl={baseUrl} supported={variant.runtime_supported} onRefresh={onRefreshCatalog} />
                      ) : activeJob ? (
                        <div className="mt-auto flex flex-col gap-1.5 pt-1">
                          <div className="flex items-center justify-between text-[10px] font-mono">
                            <span className="text-cyan-300">{t("models.downloading")}</span>
                            <span>{activeJob.progress}%</span>
                          </div>
                          <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                            <div
                              className="h-full bg-gradient-to-r from-cyan-400 to-purple-500 transition-all"
                              style={{ width: `${activeJob.progress}%` }}
                            />
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              await cancelModelDownload(baseUrl, activeJob.job_id);
                              await onRefreshCatalog();
                            }}
                            className="inline-flex items-center justify-center gap-1 rounded-xl border px-2 py-1 text-xs text-rose-300"
                            style={{
                              borderColor: "var(--border-glass)",
                              backgroundColor: "var(--bg-elevated)",
                            }}
                          >
                            <X className="w-3 h-3" />
                            {t("models.cancel")}
                          </button>
                        </div>
                      ) : variant.installed && variant.installed_quants.includes(chosenQId) ? (
                        <div className="mt-auto flex items-center justify-between gap-2 pt-1">
                          <span className="rounded-full px-2.5 py-0.5 text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                            {variant.download_only ? t("models.weightsDownloaded") : activeModelId === `${variant.id}-${chosenQId}` ? t("models.active") : t("models.installedBadge")} · {chosenQId}
                          </span>
                          {variant.runtime_supported && canSwitchVariant && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  setError(null);
                                  await onActivateQuant(variant.id, chosenQId);
                                } catch (err) {
                                  setError(err instanceof Error ? err.message : String(err));
                                }
                              }}
                              className="rounded-xl border px-2.5 py-1 text-xs text-cyan-200"
                              style={{ borderColor: "var(--border-glass)" }}
                            >
                              {t("models.load")}
                            </button>
                          )}
                          {variant.removable && !isComputeMode && (
                            <button
                              type="button"
                              onClick={() => onRequestRemove(variant, chosenQId)}
                              className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs text-rose-300 hover:border-rose-400/60"
                              style={{
                                borderColor: "var(--border-glass)",
                                backgroundColor: "var(--bg-elevated)",
                              }}
                            >
                              <Trash2 className="w-3 h-3" />
                              {t("models.remove")}
                            </button>
                          )}
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={
                            installingId === variant.id ||
                            (!variant.runtime_supported && !variant.download_only) ||
                            !chosenQId ||
                            isPostQuantUnavailable
                          }
                          onClick={async () => {
                            setError(null);
                            setInstallingId(variant.id);
                            try {
                              await startModelDownload(baseUrl, variant.id, chosenQId);
                              await onRefreshCatalog();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : String(err));
                            } finally {
                              setInstallingId((cur) => (cur === variant.id ? null : cur));
                            }
                          }}
                          className="mt-auto inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium hover:border-cyan-400/60 text-cyan-200 disabled:opacity-45"
                          style={{
                            borderColor: "var(--border-glass)",
                            backgroundColor: "var(--bg-elevated)",
                          }}
                        >
                          <Download className="w-3.5 h-3.5" />
                          {t(variant.download_only ? "models.downloadWeights" : "models.install")}
                        </button>
                      )}
                    </CatalogModelCard>
                  );
                })}
              </div>

              {totalFeaturedPages > 1 && (
                <div className="flex items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={safeFeaturedPage <= 1}
                    onClick={() => setFeaturedPage(Math.max(1, safeFeaturedPage - 1))}
                    className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs disabled:opacity-40"
                    style={{
                      borderColor: "var(--border-glass)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    {t("models.prevPage")}
                  </button>
                  <span className="text-xs font-mono" style={{ color: "var(--text-secondary)" }}>
                    {t("models.pageLabel")} {safeFeaturedPage} / {totalFeaturedPages}
                  </span>
                  <button
                    type="button"
                    disabled={safeFeaturedPage >= totalFeaturedPages}
                    onClick={() => setFeaturedPage(Math.min(totalFeaturedPages, safeFeaturedPage + 1))}
                    className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs disabled:opacity-40"
                    style={{
                      borderColor: "var(--border-glass)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  >
                    {t("models.nextPage")}
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}


              </>}
              {kind === "llm" && featuredZone !== "local" && cloud && <OllamaCloudGrid baseUrl={baseUrl} cloud={cloud} />}
            </>
          )}

          {tab === "hub" && kind === "llm" && (
            <div className="flex flex-wrap gap-2">
              {(["huggingface", "ollama"] as const).map(source => (
                <button key={source} type="button" aria-pressed={source === hubProvider} onClick={() => setHubProvider(source)}
                  className={clsx("rounded-full border px-3 py-1 text-xs", source === hubProvider ? "border-cyan-400/60 bg-cyan-500/15 text-cyan-200" : "border-white/15")}>
                  {source === "ollama" ? "Ollama" : "Hugging Face"}
                </button>
              ))}
            </div>
          )}
          {tab === "hub" && kind === "llm" && hubProvider === "ollama" && <OllamaMarketplacePanel baseUrl={baseUrl} cloud={cloud} />}
          {tab === "hub" && (kind !== "llm" || hubProvider !== "ollama") &&
            (inspectPreview ? (
              renderInspectPanel(() => setInspectPreview(null))
            ) : (
              <div className="flex flex-col gap-3">

                <form id="hub-search-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setHubPage(1);
                    setHubSubmittedQuery(hubQuery.trim());
                    setHubFilters({...hubFilterDraft, language: hubFilterDraft.language?.trim().toLowerCase()});
                    if (hubFiltersOpen) { setHubFiltersOpen(false); filtersAnchor.current?.focus(); }
                  }}
                  className="flex flex-wrap gap-2"
                >
                  <div className="flex min-w-[11rem] flex-1 items-center rounded-xl border border-white/15 focus-within:border-cyan-400/60" style={{ backgroundColor: "var(--bg-input)" }}>
                    <button ref={filtersAnchor} type="button" aria-expanded={hubFiltersOpen} aria-controls="hub-search-filters" onClick={() => setHubFiltersOpen(v => !v)}
                      className="shrink-0 border-r border-white/15 px-2 py-1.5 text-xs font-semibold">
                      {t("models.hubFilters")}{activeHubFilterCount > 0 && <span className="ml-1 text-cyan-300">{activeHubFilterCount}</span>}
                    </button>
                    <input
                    value={hubQuery}
                    onChange={(e) => setHubQuery(e.target.value)}
                    placeholder={t("models.searchPlaceholder")}
                    className="min-w-0 flex-1 bg-transparent px-2 py-1.5 text-xs outline-none"
                    style={{
                      borderColor: "var(--border-glass)",
                      backgroundColor: "var(--bg-input)",
                    }}
                  />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setHubPage(1);
                      setHubReadyOnly((v) => !v);
                    }}
                    className={clsx(
                      "inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-mono font-semibold transition-colors shrink-0",
                      hubReadyOnly
                        ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-300"
                        : "border-white/15 opacity-70 hover:opacity-100"
                    )}
                    title={t("models.readyFilterHint")}
                  >
                    <span
                      className={clsx(
                        "w-2 h-2 rounded-full",
                        hubReadyOnly ? "bg-emerald-400" : "bg-zinc-400"
                      )}
                    />
                    {t("models.crispReady")}
                  </button>
                  <button
                    type="submit"
                    disabled={hubLoading}
                    className="inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-medium hover:border-cyan-400/60"
                    style={{
                      borderColor: "var(--border-glass)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  >
                    {hubLoading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Search className="w-3.5 h-3.5" />
                    )}
                    {t("models.search")}
                  </button>
                  {hubFiltersOpen && createPortal(<div ref={filtersIsland} id="hub-search-filters" role="region" aria-label={t("models.hubFilters")} className="fixed z-[100] overflow-y-auto rounded-2xl border p-4 text-xs shadow-2xl" style={{ ...filtersPosition, background: "linear-gradient(var(--bg-elevated), var(--bg-elevated)), var(--bg-void)", borderColor: "var(--border-neon)", color: "var(--text-primary)" }}>
                    <p className="opacity-75">{t("models.hubFilter.category")}: {t("models.tab" + ({tts:"Tts",stt:"Stt",llm:"Llm",live:"Live"}[kind]))}</p>
                    <div className="mt-3 grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 164px), 1fr))" }}>
                      {([
                        ["format", ["gguf", "safetensors"]],
                        ["library", ["transformers", "pytorch", "onnx", "mlx", "diffusers", "speechbrain", "nemo", "voxcpm", "chatterbox"]],
                        ["license", ["mit", "apache-2.0", "cc-by-4.0", "cc-by-nc-4.0", "cc-by-sa-4.0", "cc-by-nc-sa-4.0", "cc0-1.0", "bsd-2-clause", "bsd-3-clause", "mpl-2.0"]],
                        ["sort", ["downloads", "newest", "likes", "trending", "updated"]],
                      ] as const).map(([field, options]) => <label key={field} className="grid min-w-0 gap-1.5 font-medium">{t("models.hubFilter." + field)}
                         <select form="hub-search-form" className="h-8 w-full min-w-0 rounded-full border border-white/15 px-3 outline-none hover:border-cyan-400/45 focus-visible:border-cyan-400/70" style={{ backgroundColor: "var(--bg-input)" }}
                           value={hubFilterDraft[field] ?? ""} onChange={e => setHubFilterDraft({ ...hubFilterDraft, [field]: e.target.value })}>
                           <option value="">{t("models.hubFilter.default")}</option>
                           {options.map(option => <option key={option} value={option}>{field === "sort" ? t("models.hubFilter." + option) : option}</option>)}
                         </select>
                      </label>)}
                      <label className="grid min-w-0 gap-1.5 font-medium">{t("models.hubFilter.language")}
                        <select form="hub-search-form" className="h-8 w-full min-w-0 rounded-full border border-white/15 px-3 outline-none hover:border-cyan-400/45 focus-visible:border-cyan-400/70" style={{ backgroundColor: "var(--bg-input)" }}
                          value={hubFilterDraft.language ?? ""} onChange={e => setHubFilterDraft({ ...hubFilterDraft, language: e.target.value })}>
                          <option value="">{t("models.hubFilter.allLanguages")}</option>
                          {["es","en","pt","ca","fr","de","it","zh","ja","ko","ar","hi","ru","uk","pl","nl","tr","vi","id"].map(code =>
                            <option key={code} value={code}>{t("models.hubLanguages." + code)}</option>)}
                        </select>
                      </label>
                    </div>
                    <label className="mt-3 flex cursor-pointer items-center gap-2 rounded-xl border border-white/10 px-3 py-2 hover:border-cyan-400/40">
                        <input type="checkbox" className="accent-cyan-400" checked={hubFilterDraft.gpu_order === "true"}
                          onChange={e => setHubFilterDraft({ ...hubFilterDraft, gpu_order: e.target.checked ? "true" : undefined })} />
                        {t("models.hubGpuOrder")}
                      </label>
                    <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-white/10 pt-3">
                      <button form="hub-search-form" type="submit" disabled={hubLoading} className="rounded-full border border-cyan-400/55 bg-cyan-500/15 px-4 py-1.5 font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/25 disabled:opacity-40">{t("models.hubFilter.apply")}</button>
                      <button type="button" className="rounded-full border border-white/15 px-4 py-1.5 font-medium transition-colors hover:border-cyan-400/40 hover:bg-white/5"
                        onClick={() => { setHubFilterDraft(emptyHubFilters); setHubFilters(emptyHubFilters); setHubReadyOnly(true); setHubPage(1); }}>
                        {t("models.hubFilter.clear")}
                      </button>
                    </div>
                  </div>, document.body)}
                 </form>
                {hubFilters.gpu_order === "true" && <p className="text-xs opacity-75">{t("models.hubGpuEstimate")}{gpuCandidateLimit != null && ` (${gpuCandidateLimit})`}</p>}

                {hubLoading || hubInspecting ? (
                  <div className="py-10 flex items-center justify-center gap-2 text-xs opacity-75">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Loading...</span>
                  </div>
                ) : hubItems.length === 0 ? (
                  <div
                    className="py-8 text-center text-xs rounded-2xl border border-dashed"
                    style={{ borderColor: "var(--border-glass)", color: "var(--text-muted)" }}
                  >
                    {t("models.hubEmpty")}
                  </div>
                ) : (
                  <div className="models-card-grid grid gap-2.5">
                    {hubItems.map((item) => (
                      <button
                        key={item.repo_id}
                        type="button"
                        onClick={async () => {
                          setHubInspecting(true);
                          try {
                            await runInspectUrl(item.repo_id);
                          } catch (err) {
                            setError(err instanceof Error ? err.message : String(err));
                          } finally {
                            setHubInspecting(false);
                          }
                        }}
                        className="rounded-2xl border p-3 text-left flex flex-col gap-1.5 hover:border-cyan-400/60 transition-colors"
                        style={{
                          borderColor: "var(--border-glass)",
                          backgroundColor: "var(--bg-input)",
                        }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-semibold truncate">{item.repo_id}</span>
                          <span
                            title={item.crispasr_reason || undefined}
                            className={clsx(
                              "rounded-full px-2 py-0.5 text-[10px] font-mono font-semibold border shrink-0",
                              item.crispasr_ready
                                ? "bg-emerald-500/20 text-emerald-300 border-emerald-400/50"
                                : "bg-rose-500/20 text-rose-300 border-rose-400/50"
                            )}
                          >
                            {item.crispasr_ready ? t("models.crispReady") : t("models.crispNotReady")}
                          </span>
                        </div>
                        {hubFilters.gpu_order === "true" && <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                          {t("models.hubGpuFit." + (item.gpu_fit ?? "unknown"))}
                          {typeof item.gpu_vram_mib === "number" && ` · ${(item.gpu_vram_mib / 1024).toFixed(1)} GiB`}
                          {item.gpu_quant && ` · ${item.gpu_quant}`}
                        </p>}
                         <div
                          className="text-[10px] font-mono flex items-center gap-2"
                          style={{ color: "var(--text-muted)" }}
                        >
                          <span>
                            {item.downloads.toLocaleString()} {t("models.downloadsCount")}
                          </span>
                          <span>·</span>
                          <span>★ {item.likes}</span>
                          {item.crispasr_backend && (
                            <>
                              <span>·</span>
                              <span className="text-cyan-300">{item.crispasr_backend}</span>
                            </>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={hubPage <= 1 || hubLoading}
                    onClick={() => setHubPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs disabled:opacity-40"
                    style={{
                      borderColor: "var(--border-glass)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    {t("models.prevPage")}
                  </button>
                  <span className="text-xs font-mono" style={{ color: "var(--text-secondary)" }}>
                    {t("models.pageLabel")} {hubPage}
                  </span>
                  <button
                    type="button"
                    disabled={!hubHasMore || hubLoading}
                    onClick={() => setHubPage((p) => p + 1)}
                    className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs disabled:opacity-40"
                    style={{
                      borderColor: "var(--border-glass)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  >
                    {t("models.nextPage")}
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
                {integrations.length > 0 && <section className="models-catalog space-y-2">
                  <h3 className="text-sm font-semibold">{t("models.optionalIntegrations")}</h3>
                  <div className="models-card-grid grid gap-3">
                    {integrations.map(entry => <article key={entry.id} className="model-card rounded-2xl border p-3" style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}>
                      <h4 className="text-sm font-semibold">{entry.name}</h4>
                      <ModelLanguagesPill languages={entry.capabilities?.languages} />
                      <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                        {t(entry.id === "xyz-ioquendo" ? "xyzIoquendo.blurb" : entry.id === "windows-sapi5" ? "models.systemVoiceIntegration" : "models.thirdPartyVoiceIntegration")}
                      </p>
                      <div className="mt-auto pt-2">
                        {entry.id === "xyz-ioquendo" ? <XyzIoquendoInstallControl baseUrl={baseUrl} onRefresh={onRefreshCatalog} />
                          : entry.id === "loquendo-tts7" ? <LoquendoInstallControl baseUrl={baseUrl} supported={entry.runtime_supported} onRefresh={onRefreshCatalog} />
                          : (
                            <>
                              <button type="button" disabled={entry.app_disabled || !entry.runtime_supported || rescanningSystemVoices} onClick={() => void rescanSystemVoices()}
                                  className="rounded-lg border border-cyan-500/35 px-3 py-2 text-xs text-[var(--accent-secondary)] disabled:opacity-40">{t("loquendo.rescan")}</button>
                              <WindowsSapiAvailabilityControl
                                baseUrl={baseUrl}
                                appDisabled={entry.app_disabled}
                                supported={entry.runtime_supported}
                                onRefresh={onRefreshCatalog}
                                onAfterChange={onActiveTtsModelChange}
                              />
                            </>
                          )}
                      </div>
                    </article>)}
                  </div>
                </section>}
              </div>
            ))}

          {tab === "import" && (
            <div className="flex flex-col gap-3">
              {/* Block 1: URL (Hugging Face / ModelScope / Direct) */}
              <div
                className="rounded-2xl border p-3.5 flex flex-col gap-2.5"
                style={{
                  borderColor: "var(--border-glass)",
                  backgroundColor: "var(--bg-input)",
                }}
              >
                <span className="text-xs font-semibold">{t("models.importUrlTitle")}</span>
                <div className="flex gap-2">
                  <input
                    value={importUrl}
                    onChange={(e) => setImportUrl(e.target.value)}
                    placeholder={t("models.importUrlPlaceholder")}
                    className="flex-1 rounded-xl border px-3 py-1.5 text-xs font-mono outline-none"
                    style={{
                      borderColor: "var(--border-glass)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  />
                  <button
                    type="button"
                    disabled={urlInspecting || !importUrl.trim()}
                    onClick={async () => {
                      setUrlInspecting(true);
                      try {
                        await runInspectUrl(importUrl);
                      } catch (err) {
                        setError(err instanceof Error ? err.message : String(err));
                      } finally {
                        setUrlInspecting(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-medium hover:border-cyan-400/60 disabled:opacity-40"
                    style={{
                      borderColor: "var(--border-glass)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  >
                    {urlInspecting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Search className="w-3.5 h-3.5" />
                    )}
                    {t("models.inspect")}
                  </button>
                </div>

                {inspectPreview && renderInspectPanel(() => setInspectPreview(null))}
              </div>

              {/* Block 2: Local Folder / File */}
              <div
                className="rounded-2xl border p-3.5 flex flex-col gap-2.5"
                style={{
                  borderColor: "var(--border-glass)",
                  backgroundColor: "var(--bg-input)",
                }}
              >
                <span className="text-xs font-semibold">{t("models.importLocalTitle")}</span>
                <div className="flex flex-wrap gap-2">
                  <input
                    value={localPath}
                    onChange={(e) => setLocalPath(e.target.value)}
                    placeholder={t("models.localPathPlaceholder")}
                    className="flex-1 min-w-[200px] rounded-xl border px-3 py-1.5 text-xs font-mono outline-none"
                    style={{
                      borderColor: "var(--border-glass)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => pickLocal(true)}
                    className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs hover:border-cyan-400/50"
                    style={{
                      borderColor: "var(--border-glass)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    {t("models.pickFolder")}
                  </button>
                  <button
                    type="button"
                    onClick={() => pickLocal(false)}
                    className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs hover:border-cyan-400/50"
                    style={{
                      borderColor: "var(--border-glass)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  >
                    <FileIcon className="w-3.5 h-3.5" />
                    {t("models.pickFile")}
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <input
                    value={localName}
                    onChange={(e) => setLocalName(e.target.value)}
                    placeholder={t("models.modelName")}
                    className="flex-1 min-w-[180px] rounded-xl border px-3 py-1.5 text-xs outline-none"
                    style={{
                      borderColor: "var(--border-glass)",
                      backgroundColor: "var(--bg-elevated)",
                    }}
                  />
                  <button
                    type="button"
                    disabled={!localPath.trim() || importingLocal}
                    onClick={handleImportLocal}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/60 bg-emerald-500/20 px-3.5 py-1.5 text-xs font-semibold text-emerald-200 disabled:opacity-40"
                  >
                    {importingLocal ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    {t("models.importNow")}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </GlassCard>

      {pendingLangRemove && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
          <GlassCard className="w-full max-w-sm p-4 flex flex-col gap-3">
            <h3 className="text-sm font-semibold">{t("models.removeLanguage")}</h3>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {t("models.removeLanguageConfirm")} ({pendingLangRemove.language})
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingLangRemove(null)}
                className="rounded-xl border px-3 py-1.5 text-xs"
                style={{ borderColor: "var(--border-glass)" }}
              >
                {t("models.cancel")}
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (
                    pendingLangRemove.mode !== "per_language_checkpoint" &&
                    pendingLangRemove.mode !== "voices_pack"
                  ) {
                    setPendingLangRemove(null);
                    return;
                  }
                  try {
                    const res = await uninstallLanguagePack(
                      baseUrl,
                      pendingLangRemove.familyId,
                      pendingLangRemove.language,
                      pendingLangRemove.mode,
                    );
                    onInstalledLanguagesChange?.(res.installed_languages);
                    await onRefreshCatalog();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setPendingLangRemove(null);
                  }
                }}
                className="rounded-xl border border-rose-400/50 bg-rose-500/20 px-3 py-1.5 text-xs text-rose-200"
              >
                {t("models.confirmRemoveLanguage")}
              </button>
            </div>
          </GlassCard>
        </div>
      )}
    </div>
  );
};
