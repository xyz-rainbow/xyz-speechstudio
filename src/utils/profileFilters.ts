import type { ModelCapabilities, VoiceProfile } from "../types/index.ts";
import { ENGINE_AUDIO_REQUIREMENTS, getEngineAudioRequirement, normalizeEngineKey } from "./personaCompatibility.ts";
import { filterPersonaRecords, type PersonaFilterRecord, type PersonaFilters } from "./personaFilters.ts";

export type ProfileSource = "local" | "downloaded";

const LANGUAGE_CODES: Record<string, string> = {
  spanish: "es", español: "es", english: "en", inglés: "en",
  french: "fr", francés: "fr", german: "de", alemán: "de",
  italian: "it", italiano: "it", portuguese: "pt", portugués: "pt",
  japanese: "ja", japonés: "ja", korean: "ko", coreano: "ko",
  chinese: "zh", chino: "zh", russian: "ru", ruso: "ru",
  arabic: "ar", árabe: "ar", hindi: "hi", indonesian: "id",
  vietnamese: "vi", vietnamita: "vi", malay: "ms", turkish: "tr",
};
function explicitLocale(value: string) {
  const language = value.trim().toLowerCase();
  if (LANGUAGE_CODES[language]) return LANGUAGE_CODES[language];
  if (!/^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i.test(value)) return "";
  try {
    return Intl.getCanonicalLocales(value.replace(/_/g, "-"))[0] ?? "";
  } catch {
    return "";
  }
}
function isoDate(seconds: number) {
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

export function profileSource(profile: Pick<VoiceProfile, "source">): ProfileSource {
  // A name match or identical transcript is not reliable proof of a download.
  return profile.source === "persona_download" ? "downloaded" : "local";
}

export type ReferenceIndicator = {
  color: "green" | "yellow" | "red";
  reason: "referenceReady" | "referenceAudioMissing" | "referenceDurationUnknown" |
    "referenceTranscriptRequired" | "referenceTranscriptRecommended" | "referenceNotBuilt" |
    "referenceEngineUnknown" | "referenceEngineUnsupported" | "referenceDurationLimit";
};

/** Metadata-based readiness; this cannot measure sound quality or verify a file's contents. */
export function profileReferenceIndicator(profile: VoiceProfile, capabilities?: ModelCapabilities): ReferenceIndicator {
  if (!profile.ref_audio_path?.trim()) return { color: "red", reason: "referenceAudioMissing" };
  const key = normalizeEngineKey(profile.engine);
  const known = Boolean(ENGINE_AUDIO_REQUIREMENTS[key] || capabilities?.voice_mode);
  if (!known) return { color: "yellow", reason: "referenceEngineUnknown" };
  const requirement = getEngineAudioRequirement(profile.engine, capabilities);
  if (!requirement.supports_cloning) return { color: "red", reason: "referenceEngineUnsupported" };
  if (requirement.ref_text_requirement === "required" && !profile.ref_text?.trim())
    return { color: "red", reason: "referenceTranscriptRequired" };
  const duration = profile.ref_duration_s;
  if (duration == null || !Number.isFinite(duration) || duration <= 0)
    return { color: "yellow", reason: "referenceDurationUnknown" };
  if (requirement.max_duration_s != null && duration > requirement.max_duration_s)
    return { color: "yellow", reason: "referenceDurationLimit" };
  if (requirement.ref_text_requirement === "recommended" && !profile.ref_text?.trim())
    return { color: "yellow", reason: "referenceTranscriptRecommended" };
  if (!profile.ready) return { color: "yellow", reason: "referenceNotBuilt" };
  return { color: "green", reason: "referenceReady" };
}

/**
 * Filter-only projection: no invented consent, voice traits, age, or region.
 * Local profiles only have a language label, transcript, engine and duration.
 */
export function profileToFilterRecord(profile: VoiceProfile): PersonaFilterRecord {
  const raw = profile.language?.trim() ?? "";
  const language = /^(auto|automatic|unknown|unspecified|und)$/i.test(raw) ? "" : raw;
  const metadata=profile.persona_metadata;
  return {
    id: profile.id,
    name: profile.name,
    language,
    locale: metadata?.locale || explicitLocale(language),
    origin: "prebuilt", // internal required filter namespace; not shown or saved
    description: "",
    author: "",
    gender: metadata?.gender,
    accent: metadata?.accent,
    tags: metadata?.tags ?? [],
    useCases: metadata?.use_cases,
    ref_text: profile.ref_text,
    recommended_engines: [profile.engine],
    audio: { duration_s: profile.ref_duration_s ?? 0 },
    created_at: isoDate(profile.created_at),
  };
}

export function filterVoiceProfiles(
  profiles: readonly VoiceProfile[],
  sources: readonly ProfileSource[],
  query: string,
  filters: PersonaFilters,
): VoiceProfile[] {
  const available = profiles.filter(p => sources.includes(profileSource(p)));
  const byId = new Map(available.map(p => [p.id, p]));
  const matches = filterPersonaRecords(available.map(profileToFilterRecord), ["prebuilt"], query, filters);
  return matches.flatMap(p => {
    const profile = byId.get(p.id);
    return profile ? [profile] : [];
  });
}
