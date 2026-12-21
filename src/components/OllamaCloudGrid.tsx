import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { checkOllamaCloudModel, fetchOllamaCloudCatalog, type OllamaCloudModel } from "../services/api";
import { CatalogModelCard } from "./CatalogModelCard";

export type RunZone = "all" | "local" | "cloud";
export function RunZoneChips({ value, onChange }: { value: RunZone; onChange: (zone: RunZone) => void }) {
  const { t } = useI18n();
  return <div role="group" aria-label={t("models.ollamaPlacement")} className="flex flex-wrap justify-center gap-2">
    {(["all", "local", "cloud"] as const).map(zone => <button type="button" key={zone} aria-pressed={zone === value} onClick={() => onChange(zone)}
      className={"rounded-full border border-[var(--border-glass)] px-2 py-0.5 text-[10px] " + (zone === value ? "ring-1 ring-current" : "opacity-70 hover:opacity-100")}>
      {t(zone === "all" ? "models.filterAll" : "models.ollamaTags." + zone)}
    </button>)}
  </div>;
}

export function useOllamaCloudCatalog(baseUrl: string, enabled: boolean) {
  const [data, setData] = useState<{ models: OllamaCloudModel[]; phase: "loading" | "ready" | "error" }>({ models: [], phase: "loading" });
  useEffect(() => {
    if (!enabled || !baseUrl) return;
    const abort = new AbortController();
    setData({ models: [], phase: "loading" });
    void fetchOllamaCloudCatalog(baseUrl, abort.signal).then(models => {
      if (!abort.signal.aborted) setData({ models, phase: "ready" });
    }, () => {
      if (!abort.signal.aborted) setData({ models: [], phase: "error" });
    });
    return () => abort.abort();
  }, [baseUrl, enabled]);
  return data;
}

export type CloudActions = { data: ReturnType<typeof useOllamaCloudCatalog>; apply: (model: string) => Promise<void>; active?: string };
const capabilities = ["vision", "embedding", "thinking", "tools"];
const statuses = ["loopback_required", "catalog_unavailable", "not_found", "not_chat", "offline", "sign_in", "unsupported"];
export function OllamaCloudGrid({ baseUrl, cloud, query = "", tags = [] }: { baseUrl: string; cloud: CloudActions; query?: string; tags?: string[] }) {
  const { t } = useI18n();
  const lock = useRef(false);
  const [pending, setPending] = useState("");
  const [failure, setFailure] = useState<{ id: string; reason: string }>();
  const models = cloud.data.models.filter(item => item.id.includes(query) && tags.every(tag => item.capabilities.includes(tag)));
  async function apply(model: OllamaCloudModel) {
    if (!baseUrl || lock.current || !model.can_chat) return;
    lock.current = true;
    setPending(model.id);
    setFailure(undefined);
    try {
      const result = await checkOllamaCloudModel(baseUrl, model.id);
      if (result.status === "ready" && result.model) await cloud.apply(result.model);
      else setFailure({ id: model.id, reason: statuses.includes(result.status) ? result.status : "unsupported" });
    } catch {
      setFailure({ id: model.id, reason: "failed" });
    } finally {
      lock.current = false;
      setPending("");
    }
  }
  return <section className="flex flex-col gap-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">Ollama Cloud</h3>
      <a href="https://ollama.com/search?c=cloud" target="_blank" rel="noopener noreferrer" className="text-xs text-[var(--accent-secondary)] underline">{t("models.ollamaBrowseOfficial")}</a>
    </div>
    <p className="text-xs opacity-80">{t("models.ollamaCloudNotice")}</p>
    {!baseUrl || cloud.data.phase === "error" ? <p role="status" className="text-xs">{t("models.ollamaCloudStatus.catalog_unavailable")}</p> :
      cloud.data.phase === "loading" ? <p role="status" className="text-xs">{t("models.ollamaCloudLoading")}</p> :
      models.length === 0 ? <p className="text-xs">{t("models.ollamaNoResults")}</p> : <div className="models-card-grid grid gap-3">
        {models.map(model => {
          const isActive = cloud.active === model.id + (model.id.includes(":") ? "-cloud" : ":cloud");
          return <CatalogModelCard key={model.id} style={{borderColor:"var(--border-glass)", backgroundColor:"var(--bg-input)"}}>
            <h4 className="break-all text-sm font-semibold">{model.id}</h4>
            <div className="flex flex-wrap gap-1">
              {["cloud", ...capabilities.filter(tag => model.capabilities.includes(tag))].map(tag =>
                <span key={tag} className="rounded-full border border-[var(--border-glass)] bg-violet-500/10 px-2 py-0.5 text-[10px]">{t("models.ollamaTags." + tag)}</span>)}
            </div>
            {model.can_chat ? <button type="button" disabled={isActive || !baseUrl || !!pending} onClick={() => void apply(model)}
              className="mt-auto rounded-full border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs text-[var(--accent-secondary)] disabled:opacity-40">
              {t(isActive ? "models.active" : pending === model.id ? "models.ollamaCloudChecking" : "models.ollamaCloudApply")}
            </button> : <p className="mt-auto text-xs opacity-70">{t("models.ollamaCloudStatus.not_chat")}</p>}
            {failure?.id === model.id && <p role="alert" className="text-xs text-rose-500">{t("models.ollamaCloudStatus." + failure.reason)}</p>}
          </CatalogModelCard>;
        })}
      </div>}
  </section>;
}
