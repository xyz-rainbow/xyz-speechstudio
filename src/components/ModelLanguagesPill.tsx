import { useI18n } from "../i18n";
import { compactLanguageCodes } from "../utils/modelLanguageCodes";

interface Props { languages?: readonly string[] | null }

/** Compact catalog language facts. Read-only; installation-specific controls stay separate. */
export function ModelLanguagesPill({ languages }: Props) {
  const { t, lang } = useI18n();
  const { codes, visible, more } = compactLanguageCodes(languages);
  if (!codes.length) return null;
  const displayName = (code: string) => {
    if (code === "all") return t("models.filterAll");
    try { return new Intl.DisplayNames([lang], { type:"language", fallback:"none" }).of(code) ?? code.toUpperCase(); }
    catch { return code.toUpperCase(); }
  };
  const full = codes.map(code => code.toUpperCase() + " — " + displayName(code)).join("\n");
  const title = t("models.languages") + ":\n" + full;
  return <span tabIndex={0} title={title} aria-label={title}
    className="self-start inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-mono whitespace-nowrap focus-visible:outline focus-visible:outline-1 focus-visible:outline-cyan-400"
    style={{ borderColor:"var(--border-glass)",color:"var(--text-muted)" }}>
    <span className="truncate">{visible.map(code => code === "ALL" ? t("models.filterAll").toUpperCase() : code).join(" · ")}</span>{more > 0 && <span className="shrink-0">+{more}</span>}
  </span>;
}
