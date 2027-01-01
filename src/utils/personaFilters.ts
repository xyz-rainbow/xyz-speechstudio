import type { PersonaOrigin, PersonaRecord } from "../types/persona.ts";
import taxonomy from "./persona-taxonomy.json" with { type: "json" };

export const FACET_TAXONOMY = taxonomy;
export const UNSPECIFIED = "__unspecified__";
export type PersonaSort = "" | typeof UNSPECIFIED | "name_asc" | "name_desc" | "newest" | "duration";
export type PersonaFilterRecord = Pick<PersonaRecord,"id"|"name"|"language"|"locale"|"origin"|"description"|"author"|"tags"|"gender"|"accent"|"useCases"|"created_at"> & {
  audio: {duration_s: number}; ref_text?: string; recommended_engines?: string[];
};
export interface PersonaFilters {
  language: string; locale: string; accent: string; gender: string; age: string;
  quality: string[]; useCase: string[]; sort: PersonaSort;
}
export const DEFAULT_PERSONA_FILTERS: PersonaFilters = {
  language:"", locale:"", accent:"", gender:"", age:"", quality:[], useCase:[], sort:"",
};
export const QUALITIES:Record<string,string[]> = Object.fromEntries(taxonomy.qualities.map(x=>[x.id,x.exact_aliases]));
export const USE_CASES:Record<string,string[]> = Object.fromEntries(taxonomy.useCases.map(x=>[x.id,x.exact_aliases]));
const AGES:Record<string,string[]> = {
  child:["child","childlike","infantile","infantil"], teen:["teen","teenager","adolescent","adolescente"],
  young:["young","youthful","young adult","joven","jovem","jeune"], adult:["adult","adulta","adulto"],
  middle_aged:["middle aged","middleaged","meia idade","mediana edad"],
  mature:["mature","elderly","senior","old","madura","maduro","maturité","mayor"],
};
const GENDERS:Record<string,string[]> = {
  male:["male","masculino","masculine","masculin","masculina"], female:["female","feminino","femenino","feminine","feminina","femenina"],
  neutral:["neutral","neutro","neutra"], androgynous:["androgynous","androgynous voice","androgina","androgino"],
};
export function normalizeFacet(value:string) {
  return value.replace(/([a-z])([A-Z])/g,"$1 $2").normalize("NFKD").replace(/\p{Diacritic}/gu,"").toLowerCase().replace(/[-_\s]+/g," ").trim();
}
function meaningful(value:string|undefined) {
  const n=normalizeFacet(value??"");
  return n && !["unknown","unspecified","auto","automatic","none","n/a","sin especificar"].includes(n)?n:"";
}
const has=(values:string[],choices:string[])=>choices.some(x=>values.includes(normalizeFacet(x)));
function tagsOf(item:PersonaFilterRecord){return (item.tags??[]).map(normalizeFacet);}
function matched(values:string[],table:Record<string,string[]>){return Object.entries(table).filter(([,aliases])=>has(values,aliases)).map(([key])=>key);}
export function languageKey(item:Pick<PersonaFilterRecord,"language"|"locale">):string{
  const part=item.locale?.split(/[-_]/)[0]?.toLowerCase();
  if (part && /^[a-z]{2,3}$/.test(part)) return part==="cmn"?"zh":part;
  const source=meaningful(item.language);
  return source==="cmn"?"zh":source;
}
export function languageName(key:string,lang:string){
  try{return new Intl.DisplayNames([lang],{type:"language",fallback:"none"}).of(key)||key;}catch{return key;}
}
export function regionKey(item:Pick<PersonaFilterRecord,"locale">):string{
  if(!item.locale)return "";
  try{return new Intl.Locale(item.locale.replace(/_/g,"-")).region?item.locale:"";}catch{return "";}
}
export function accentKey(item:Pick<PersonaFilterRecord,"accent">){return meaningful(item.accent);}
export function voiceGender(item:PersonaFilterRecord):string{
  const value=meaningful(item.gender);
  const hits=matched(value?[value]:tagsOf(item),GENDERS);
  return hits.length===1?hits[0]:"";
}
export function ageIds(item:PersonaFilterRecord){return matched(tagsOf(item),AGES);}
export function qualityIds(item:PersonaFilterRecord){return matched(tagsOf(item),QUALITIES);}
export function useCaseIds(item:PersonaFilterRecord){return matched((item.useCases??item.tags??[]).map(normalizeFacet),USE_CASES);}
export function activePersonaFilterCount(filters:PersonaFilters){
  return Object.values(filters).filter(value=>Array.isArray(value)?value.length>0:value!=="").length;
}
export function singleMatches(actual:string,selected:string){return !selected||(selected===UNSPECIFIED?!actual:actual===selected);}
function multiMatches(actual:string[],selected:string[]){
  return !selected.length||selected.some(v=>v===UNSPECIFIED?!actual.length:actual.includes(v));
}
export function filterPersonaRecords<T extends PersonaFilterRecord>(items:readonly T[],origins:readonly PersonaOrigin[],search:string,filters:PersonaFilters):T[]{
  const q=normalizeFacet(search);
  const selected=items.filter(item=>{
    if(!origins.includes(item.origin))return false;
    if(!singleMatches(languageKey(item),filters.language)||!singleMatches(regionKey(item),filters.locale)||!singleMatches(accentKey(item),filters.accent)||!singleMatches(voiceGender(item),filters.gender))return false;
    if(!multiMatches(ageIds(item),filters.age?[filters.age]:[])||!multiMatches(qualityIds(item),filters.quality)||!multiMatches(useCaseIds(item),filters.useCase))return false;
    const hay=normalizeFacet([item.name,item.description,item.author,item.language,item.locale,item.accent??"",item.gender??"",...item.tags,...(item.useCases??[]),item.ref_text??"",...(item.recommended_engines??[])].join(" "));
    return !q||hay.includes(q);
  });
  if(filters.sort===UNSPECIFIED)return selected;
  return selected.sort((a,b)=>{
    if(filters.sort==="newest")return b.created_at.localeCompare(a.created_at);
    if(filters.sort==="duration")return a.audio.duration_s-b.audio.duration_s;
    return (filters.sort==="name_desc"?-1:1)*a.name.localeCompare(b.name);
  });
}
