import { useState } from "react";
import { FileUp, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { pickFile } from "../../services/fileDialog";
import { BorderBeamButton } from "../BorderBeamButton";
import type { ReaderAdapterInfo } from "../../services/readerApi";

interface Props {
  open: boolean;
  adapters: ReaderAdapterInfo[];
  busy: boolean;
  onClose: () => void;
  onImportPath: (filePath: string) => Promise<void>;
  onImportText: (text: string, title: string) => Promise<void>;
}

export function ReaderImportModal({ open, adapters, busy, onClose, onImportPath, onImportText }: Props) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"file" | "paste">("file");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");

  if (!open) return null;

  const supportedExts = adapters
    .filter((a) => a.available)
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
            <button
              type="button"
              onClick={() => setTab("file")}
              className={tab === "file" ? "reader-pill-btn is-primary" : "reader-pill-btn"}
              style={tab === "file" ? undefined : { borderColor: "transparent", backgroundColor: "transparent" }}
            >
              {t("reader.importFileTab")}
            </button>
            <button
              type="button"
              onClick={() => setTab("paste")}
              className={tab === "paste" ? "reader-pill-btn is-primary" : "reader-pill-btn"}
              style={tab === "paste" ? undefined : { borderColor: "transparent", backgroundColor: "transparent" }}
            >
              {t("reader.importPasteTab")}
            </button>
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
