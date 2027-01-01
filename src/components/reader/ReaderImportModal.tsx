import { useState } from "react";
import { FileUp, Globe, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { pickFile } from "../../services/fileDialog";
import type { ReaderAdapterInfo } from "../../services/readerApi";
import { BorderBeamButton } from "../BorderBeamButton";

interface Props {
  open: boolean;
  initialTab?: "file" | "url" | "paste";
  adapters: ReaderAdapterInfo[];
  busy: boolean;
  onClose: () => void;
  onImportPath: (filePath: string) => Promise<void>;
  onImportText: (text: string, title: string) => Promise<void>;
  onImportUrl: (url: string) => Promise<void>;
}

export function ReaderImportModal({
  open,
  initialTab = "file",
  adapters,
  busy,
  onClose,
  onImportPath,
  onImportText,
  onImportUrl,
}: Props) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"file" | "url" | "paste">(initialTab);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);

  if (!open) return null;

  const supportedExts = adapters
    .filter((a) => a.available && !a.extensions.some((e) => e.startsWith("http")))
    .flatMap((a) => a.extensions.map((e) => e.replace(/^\./, "")));

  const handleBrowse = async () => {
    const picked = await pickFile({
      title: t("reader.importTitle"),
      filters: supportedExts.length
        ? [{ name: "Reader Documents", extensions: supportedExts }]
        : undefined,
    });
    if (picked) {
      await onImportPath(picked);
    }
  };

  const handlePasteSubmit = async () => {
    const clean = text.trim();
    if (!clean) return;
    await onImportText(clean, title.trim() || t("reader.pastedTitle"));
    setTitle("");
    setText("");
  };

  const handleUrlSubmit = async () => {
    const clean = url.trim();
    if (!/^https?:\/\//i.test(clean)) {
      setUrlError(t("reader.urlInvalidScheme"));
      return;
    }
    setUrlError(null);
    try {
      await onImportUrl(clean);
      setUrl("");
    } catch (err) {
      setUrlError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-md"
      style={{ backgroundColor: "var(--overlay-bg)" }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("reader.importTitle")}
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-xl flex-col overflow-hidden rounded-[20px] border backdrop-blur-xl"
        style={{
          backgroundColor: "var(--bg-surface-strong)",
          borderColor: "var(--border-neon)",
          boxShadow: "var(--glow-card)",
        }}
      >
        <div
          className="flex items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: "var(--border-glass)" }}
        >
          <span className="text-sm font-semibold">{t("reader.importTitle")}</span>
          <button type="button" onClick={onClose} className="reader-pill-btn" aria-label={t("synthesize.cancel")}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex flex-col gap-3 p-4">
          <div
            className="inline-flex w-fit items-center gap-1 rounded-full border p-1"
            style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
          >
            {(
              [
                { id: "file", label: t("reader.importFileTab") },
                { id: "url", label: t("reader.importUrlTab") },
                { id: "paste", label: t("reader.importPasteTab") },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  setUrlError(null);
                }}
                className={tab === item.id ? "reader-pill-btn is-primary" : "reader-pill-btn"}
                style={tab === item.id ? undefined : { borderColor: "transparent", backgroundColor: "transparent" }}
              >
                {item.label}
              </button>
            ))}
          </div>

          {tab === "file" ? (
            <div className="flex flex-col gap-3">
              <div
                className="flex flex-col items-center gap-2 rounded-2xl border border-dashed p-6 text-center"
                style={{ borderColor: "var(--border-neon)", backgroundColor: "var(--bg-elevated)" }}
              >
                <FileUp className="h-6 w-6 text-purple-400" />
                <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  {t("reader.importHint")}
                </p>
                <BorderBeamButton
                  disabled={busy}
                  onClick={() => void handleBrowse()}
                  className="mt-1"
                >
                  {busy ? t("reader.importing") : t("reader.browseFile")}
                </BorderBeamButton>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {adapters.map((adapter) => (
                  <span
                    key={adapter.name}
                    title={adapter.available ? adapter.name : t("reader.adapterUnavailable")}
                    className="rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase"
                    style={{
                      borderColor: adapter.available ? "rgba(192,132,252,0.45)" : "var(--border-glass)",
                      backgroundColor: "var(--bg-input)",
                      color: adapter.available ? "var(--text-primary)" : "var(--text-muted)",
                    }}
                  >
                    {adapter.extensions.map((e) => e.replace(/^\./, "")).join(" / ")}
                    {!adapter.available ? " · optional" : ""}
                  </span>
                ))}
              </div>
            </div>
          ) : tab === "url" ? (
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center gap-2 rounded-full border px-3 h-9"
                   style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}>
                <Globe className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                <input
                  type="url"
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    if (urlError) setUrlError(null);
                  }}
                  placeholder={t("reader.urlPlaceholder")}
                  className="w-full bg-transparent text-xs outline-none"
                />
              </div>
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                {t("reader.urlHint")}
              </p>
              {urlError && (
                <p className="text-xs text-rose-300" role="alert">
                  {urlError}
                </p>
              )}
              <div className="flex justify-end">
                <BorderBeamButton
                  disabled={busy || !url.trim()}
                  onClick={() => void handleUrlSubmit()}
                >
                  {busy ? t("reader.importing") : t("reader.importUrlAction")}
                </BorderBeamButton>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t("reader.pastedTitlePlaceholder")}
                className="h-8 rounded-full border px-3 text-xs outline-none"
                style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
              />
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={6}
                placeholder={t("reader.pastedTextPlaceholder")}
                className="rounded-xl border p-3 text-xs outline-none"
                style={{ borderColor: "var(--border-glass)", backgroundColor: "var(--bg-input)" }}
              />
              <div className="flex justify-end">
                <BorderBeamButton
                  disabled={busy || !text.trim()}
                  onClick={() => void handlePasteSubmit()}
                >
                  {busy ? t("reader.importing") : t("reader.addToLibrary")}
                </BorderBeamButton>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
