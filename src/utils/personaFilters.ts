import type { PersonaOrigin, PersonaRecord } from "../types/persona.ts";

export type PersonaSort = "name_asc" | "name_desc" | "newest" | "duration";
export interface PersonaFilters {
  language: string;
  locale: string;
  accent: string;
  gender: string;
  age: string;
  quality: string;
  useCase: string;
  sort: PersonaSort;
}
export const DEFAULT_PERSONA_FILTERS: PersonaFilters = {
  language: "", locale: "", accent: "", gender: "", age: "", quality: "", useCase: "", sort: "name_asc",
};

export const QUALITIES: Record<string, string[]> = {
  warm: ["warm", "warmth", "calidez", "cálido", "cálida", "acolhedora", "acolhedor", "calorosa", "caloroso", "chaleureux", "chaleureuse"],
  natural: ["natural", "authentic", "genuine"],
  clear: ["clear", "crisp", "articulate", "clean", "claro", "clara", "claire", "clair", "claridad", "klar", "deutlich"],
  calm: ["calm", "serene", "relaxed", "soothing", "calmo", "calma", "sereno", "serena", "chill", "tranquilo", "tranquila", "calme", "ruhig"],
  professional: ["professional", "polished", "profesional", "profissional", "professionnel", "professionnelle", "professionell"],
  friendly: ["friendly", "approachable", "trustworthy", "welcoming", "amigable", "amistoso", "amistosa", "amigável", "cercano", "cercana", "sympathique", "freundlich"],
  deep: ["deep", "resonant", "rich", "grave", "profundo", "profunda", "profonde", "profond", "tief"],
  expressive: ["expressive", "emotional", "dynamic", "expressivo", "expressiva", "expresivo", "expresiva", "dinâmico", "dinâmica", "dinámico", "dinámica", "expressif", "expressive", "ausdrucksstark"],
  confident: ["confident", "secure", "assured", "confiante", "seguro", "segura", "sûr de soi", "selbstbewusst"],
  energetic: ["energetic", "upbeat", "lively", "bright", "energético", "energética", "enérgico", "enérgica", "animado", "animada", "énergique", "energetisch"],
  soft: ["soft", "gentle", "smooth", "velvety", "suave", "doux", "douce", "sanft"],
  conversational: ["conversational", "casual", "conversation", "conversacional", "conversação", "conversationnel", "conversationnelle"],
  narrative: ["narrative", "narrative story", "storytelling", "narration", "narrativo", "narrativa", "narrativ", "narratif", "narrative"],
  elegant: ["elegant", "refined", "elegante", "élégant", "élégante"],
  authoritative: ["authoritative", "commanding"],
  persuasive: ["persuasive", "convincing", "persuasivo", "persuasiva", "persuasif", "persuasive", "convincente"],
  cheerful: ["cheerful", "playful", "happy", "alegre", "joyeux", "joyeuse", "fröhlich"],
  versatile: ["versatile", "versátil", "polyvalent", "polyvalente"],
  textured: ["raspy", "husky", "gravelly", "áspero", "áspera", "rouco", "rouca"],
  dramatic: ["dramatic", "intense", "cinematic", "dramático", "dramática", "dramatique", "dramatisch"],
};
export const USE_CASES: Record<string, string[]> = {
  audiobook: ["audiobook", "audiobook narration", "narration", "narrative", "narrative story", "storytelling", "bedtime story", "children story", "sleep stories", "casual narration", "dramatic narration", "dramatic reading", "mystery narration", "horror narration", "horror story", "thriller audiobook", "fantasy audiobook", "nighttime narration"],
  podcast: ["podcast", "podcast hosting", "podcast host", "podcast intro", "crime podcast", "true crime podcast", "narrative podcast", "youth podcast"],
  documentary: ["documentary", "documentary narration", "documentary voiceover", "mystery documentary", "youtube documentary"],
  education: ["educational", "education", "educational content", "tutorial", "e learning", "e learning course", "elearning", "online course", "lecture", "informative educational", "explainer", "explainer video", "educational video", "training", "bildung", "science content", "children education", "personal development"],
  conversation: ["conversational", "conversation", "conversational ai", "virtual assistant", "voice assistant", "assistant", "casual chat", "casual conversation", "customer service", "customer support", "customer care", "ivr"],
  advertising: ["commercial", "advertisement", "advertising", "promo", "promotional", "sales", "brand storytelling", "brand story", "werbung", "tv commercial", "promotional content"],
  social: ["social media", "vlog", "youtube", "youtube narration", "content creation", "lifestyle content", "vlogs", "casual videos", "everyday content", "review"],
  corporate: ["corporate", "corporate training", "corporate narration", "business", "business presentation", "corporate video", "corporate presentation", "presentation"],
  characters: ["character", "character animation", "characters animation", "character voice", "animation", "anime", "video game", "drama", "comedy", "dialogue", "dubbing", "vtuber", "entertainment", "audio drama", "cinematic", "movie trailer", "thriller", "comedy sketch", "character acting", "game npc", "entertainment tv", "tv production"],
  relaxation: ["meditation", "relaxation", "asmr", "wellness", "mindfulness", "guided meditation", "meditation guide", "sleep"],
  news: ["news", "radio", "announcement", "interview", "nachrichten", "breaking news", "news report", "news anchor", "sports commentary", "sports announcement"],
};
const AGES: Record<string, string[]> = {
  young: ["young", "youthful", "young adult", "joven", "jovem", "jeune"],
  adult: ["adult"],
  middle_aged: ["middle aged", "middleaged", "meia idade", "mediana edad"],
  mature: ["mature", "elderly", "senior", "old", "madura", "maduro", "maturité"],
};

export function normalizeFacet(value: string) {
  return value.normalize("NFKC").replace(/([a-z])([A-Z])/g, "$1 $2").toLocaleLowerCase().replace(/[-_\s]+/g, " ").trim();
}
function searchable(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase();
}
export function languageKey(item: Pick<PersonaRecord, "language" | "locale">): string {
  const part = item.locale?.split(/[-_]/)[0]?.toLowerCase();
  if (part && /^[a-z]{2,3}$/.test(part)) return part === "cmn" ? "zh" : part;
  return normalizeFacet(item.language ?? "");
}
export function languageName(key: string, lang: string) {
  try {
    return new Intl.DisplayNames([lang], { type: "language", fallback: "none" }).of(key) || key;
  } catch { return key; }
}
const has = (values: string[], choices: string[]) => choices.some(x => values.includes(normalizeFacet(x)));
function tagsOf(item: PersonaRecord) { return item.tags.map(normalizeFacet); }
export function voiceGender(item: PersonaRecord): string {
  const val = normalizeFacet(item.gender ?? "");
  if (val === "male" || val === "female" || val === "neutral") return val;
  const tags = tagsOf(item);
  const hits = Object.entries({male:["male","masculino","masculine","masculin","masculina"], female:["female","feminino","femenino","feminine","feminina","femenina"],neutral:["neutral","neutro","neutra"]}).filter(([,choices]) => has(tags, choices)).map(([key]) => key);
  return hits.length === 1 ? hits[0] : "";
}
export function filterPersonaRecords(items: PersonaRecord[], origins: PersonaOrigin[], search: string, filters: PersonaFilters): PersonaRecord[] {
  const q = searchable(search.trim());
  const selected = items.filter(item => {
    if (!origins.includes(item.origin)) return false;
    if (filters.language && languageKey(item) !== filters.language) return false;
    if (filters.locale && item.locale !== filters.locale) return false;
    if (filters.accent && normalizeFacet(item.accent ?? "") !== filters.accent) return false;
    if (filters.gender && voiceGender(item) !== filters.gender) return false;
    const tags = tagsOf(item);
    if (filters.age && !has(tags, AGES[filters.age] ?? [])) return false;
    if (filters.quality && !has(tags, QUALITIES[filters.quality] ?? [])) return false;
    if (filters.useCase && !has([...(item.useCases ?? []).map(normalizeFacet), ...tags], USE_CASES[filters.useCase] ?? [])) return false;
    const hay = [item.name, item.description, item.author, item.language, item.locale, item.accent ?? "", item.gender ?? "", ...item.tags, ...(item.useCases ?? [])].join(" ");
    return !q || searchable(hay).includes(q);
  });
  return selected.sort((a,b) => {
    if (filters.sort === "newest") return b.created_at.localeCompare(a.created_at);
    if (filters.sort === "duration") return a.audio.duration_s - b.audio.duration_s;
    return (filters.sort === "name_desc" ? -1 : 1) * a.name.localeCompare(b.name);
  });
}
