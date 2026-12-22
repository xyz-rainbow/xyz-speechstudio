import { useState } from "react";
import { useI18n } from "../i18n";

type Props = {
  baseUrl: string;
  appDisabled: boolean | undefined;
  supported: boolean;
  onRefresh: () => Promise<void>;
  onAfterChange?: (activeTtsModel: string) => void;
};

export function WindowsSapiAvailabilityControl({
  baseUrl,
  appDisabled,
  supported,
  onRefresh,
  onAfterChange,
}: Props) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState("");
  if (appDisabled === undefined || !supported) return null;
  const enable = appDisabled;

  async function update(enabled: boolean) {
    if (!enabled && !confirm) {
      setConfirm(true);
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const endpoint = new URL(baseUrl);
      if (
        !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname) ||
        !["http:", "https:"].includes(endpoint.protocol)
      ) {
        throw new Error(t("models.sapiLocalOnly"));
      }
      const result = await fetch(new URL("/api/models/windows-sapi5/availability", endpoint), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      if (!result.ok) throw new Error(t("models.sapiUpdateFailed"));
      const settings = await result.json();
      if (settingIsValid(settings, enabled)) onAfterChange?.(settings.active_tts_model);
      else throw new Error(t("models.sapiNotConfirmed"));
      await onRefresh();
      setConfirm(false);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : t("models.sapiUpdateFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 space-y-2">
      {confirm && (
        <p className="text-xs text-[var(--text-secondary)]">{t("models.sapiConfirmHint")}</p>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={() => void update(enable)}
        className="rounded-lg border border-[var(--border-glass)] px-3 py-1.5 text-xs text-[var(--text-primary)] disabled:opacity-40"
      >
        {enable
          ? t("models.sapiRestore")
          : confirm
            ? t("models.sapiConfirmRemove")
            : t("models.sapiRemove")}
      </button>
      {confirm && (
        <button
          type="button"
          className="ml-2 text-xs text-[var(--text-secondary)]"
          onClick={() => setConfirm(false)}
          disabled={busy}
        >
          {t("models.cancel")}
        </button>
      )}
      {message && (
        <p role="alert" className="text-xs text-rose-500">
          {message}
        </p>
      )}
    </div>
  );
}

function settingIsValid(
  value: unknown,
  enabled: boolean
): value is { enabled: boolean; active_tts_model: string } {
  return (
    !!value &&
    typeof value === "object" &&
    "enabled" in value &&
    value.enabled === enabled &&
    "active_tts_model" in value &&
    typeof value.active_tts_model === "string"
  );
}
