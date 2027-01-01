import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { useI18n } from "../i18n";
import { accentKey, FACET_TAXONOMY, languageKey, languageName, normalizeFacet, qualityIds, regionKey, singleMatches, UNSPECIFIED, useCaseIds } from "../utils/personaFilters";
import type { PersonaFilterRecord, PersonaFilters, PersonaSort } from "../utils/personaFilters";

interface Props {
  items: readonly PersonaFilterRecord[];
  draftFilters: PersonaFilters;
  setDraftFilters: React.Dispatch<React.SetStateAction<PersonaFilters>>;
  onReset:()=>void;
  onApply:()=>void;
}
type SingleKey=Exclude<keyof PersonaFilters,"quality"|"useCase">;
type MultiKey="quality"|"useCase";
const fieldStyle={backgroundColor:"var(--bg-input)",borderColor:"var(--border-glass)",color:"var(--text-primary)"};
const fieldClass="rounded-xl border px-2.5 py-1.5 text-xs outline-none min-w-0";
const unique=(values:string[])=>[...new Set(values.filter(Boolean))];

export function PersonaFilterPanel({items,draftFilters,setDraftFilters,onReset,onApply}:Props){
  const {t,lang}=useI18n();
  const [open,setOpen]=useState<keyof PersonaFilters|null>(null);
  const [search,setSearch]=useState("");
  const ref=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const outside=(e:PointerEvent)=>{if(ref.current&&!ref.current.contains(e.target as Node)) setOpen(null);};
    document.addEventListener("pointerdown",outside);
    return ()=>document.removeEventListener("pointerdown",outside);
  },[]);
  const languageItems=useMemo(()=>items.filter(i=>singleMatches(languageKey(i),draftFilters.language)),[items,draftFilters.language]);
  const regionItems=useMemo(()=>languageItems.filter(i=>singleMatches(regionKey(i),draftFilters.locale)),[languageItems,draftFilters.locale]);
  const scoped=useMemo(()=>regionItems.filter(i=>singleMatches(accentKey(i),draftFilters.accent)),[regionItems,draftFilters.accent]);
  const counts=useMemo(()=>{
    const q:Record<string,number>={},u:Record<string,number>={};
    for(const i of scoped){
      for(const id of qualityIds(i))q[id]=(q[id]??0)+1;
      for(const id of useCaseIds(i))u[id]=(u[id]??0)+1;
    }
    return {quality:q,useCase:u};
  },[scoped]);
  const labels=(values:string[])=>values.map(value=>({value,label:t(`persona.facet_${value}`)}));
  const options=(values:string[],format:(v:string)=>string)=>unique(values).map(value=>({value,label:format(value)})).sort((a,b)=>a.label.localeCompare(b.label,lang));
  const select=(key:SingleKey,choices:{value:string;label:string}[])=>{
    const all=[{value:"",label:t("persona.filterAny")},{value:UNSPECIFIED,label:t("persona.filterUnspecified")},...choices];
    const current=all.find(o=>o.value===draftFilters[key])?.label??t("persona.filterAny");
    return <div key={key} className="relative flex flex-col gap-1 min-w-0">
      <span className="text-[11px]" style={{color:"var(--text-secondary)"}}>{t(`persona.filter_${key}`)}</span>
      <button type="button" className={fieldClass+" flex gap-1 items-center justify-between text-left"} style={fieldStyle}
        aria-expanded={open===key} aria-label={t(`persona.filter_${key}`)}
        onClick={()=>{setOpen(open===key?null:key);setSearch("");}}>
        <span className="truncate">{current}</span><ChevronDown className="w-3 h-3 shrink-0"/>
      </button>
      {open===key&&<div className="absolute z-40 end-0 top-full mt-1 min-w-[180px] w-full rounded-xl border p-2 shadow-xl" style={{...fieldStyle,backgroundColor:"var(--bg-filter-menu, var(--bg-elevated))"}} onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();setOpen(null);}}}>
        {choices.length>7&&<label className="relative block mb-2"><Search className="absolute start-2 top-2 w-3 h-3 opacity-60"/>
          <input autoFocus value={search} onChange={e=>setSearch(e.target.value)} placeholder={t("persona.filterSearch")} aria-label={t("persona.filterSearch")} className={fieldClass+" w-full ps-6"} style={fieldStyle}/>
        </label>}
        <div className="max-h-60 overflow-y-auto pe-1 space-y-1">
          {all.filter(o=>!search||normalizeFacet(o.label).includes(normalizeFacet(search))).map(o=>
            <button type="button" key={o.value} aria-pressed={draftFilters[key]===o.value}
              className={`block w-full text-left text-xs px-2 py-1.5 rounded hover:bg-white/10 ${draftFilters[key]===o.value?"bg-cyan-500/10 text-cyan-200":""}`}
              onClick={()=>{const value=o.value;setDraftFilters(p=>({...p,[key]:key==="sort"?value as PersonaSort:value,...(key==="language"?{locale:"",accent:""}:key==="locale"?{accent:""}:{})}));setOpen(null);}}>
              {o.label}
            </button>)}
        </div>
      </div>}
    </div>;
  };
  const multi=(key:MultiKey)=>{
    const entries=key==="quality"?FACET_TAXONOMY.qualities:FACET_TAXONOMY.useCases;
    const groups=key==="quality"?FACET_TAXONOMY.qualityGroups:FACET_TAXONOMY.useCaseGroups;
    const selected=draftFilters[key];
    const label=(id:string)=>id===UNSPECIFIED?t("persona.filterUnspecified"):t(`persona.facet_${id}`);
    const match=(id:string)=>!search||normalizeFacet(label(id)).includes(normalizeFacet(search));
    const toggle=(id:string)=>setDraftFilters(p=>({...p,[key]:p[key].includes(id)?p[key].filter(x=>x!==id):[...p[key],id]}));
    return <div className="relative flex flex-col gap-1 min-w-0" key={key}>
      <span className="text-[11px]" style={{color:"var(--text-secondary)"}}>{t(`persona.filter_${key}`)}</span>
      <button type="button" className={fieldClass+" flex gap-1 items-center justify-between text-left"} style={fieldStyle}
        aria-expanded={open===key} aria-label={t(`persona.filter_${key}`)}
        onClick={()=>{setOpen(open===key?null:key);setSearch("");}}>
        <span className="truncate">{selected.length===0?t("persona.filterAny"):selected.length===1?label(selected[0]):`${selected.length} ${t("persona.filterSelected")}`}</span><ChevronDown className="w-3 h-3 shrink-0"/>
      </button>
      {open===key&&<div className="absolute z-40 start-0 top-full mt-1 min-w-[220px] w-full rounded-xl border p-2 shadow-xl" style={{...fieldStyle,backgroundColor:"var(--bg-filter-menu, var(--bg-elevated))"}} onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();setOpen(null);}}}>
        <label className="relative block mb-2"><Search className="absolute start-2 top-2 w-3 h-3 opacity-60"/>
          <input autoFocus value={search} onChange={e=>setSearch(e.target.value)} placeholder={t("persona.filterSearch")} aria-label={t("persona.filterSearch")} className={fieldClass+" w-full ps-6"} style={fieldStyle}/>
        </label>
        <div className="max-h-60 overflow-y-auto pe-1 space-y-1">
          <button type="button" onClick={()=>setDraftFilters(p=>({...p,[key]:[]}))} className="block w-full text-left text-xs px-2 py-1 rounded hover:bg-white/10" aria-pressed={!selected.length}>{t("persona.filterAny")}</button>
          <label className="flex gap-2 items-center text-xs px-2 py-1 cursor-pointer"><input type="checkbox" checked={selected.includes(UNSPECIFIED)} onChange={()=>toggle(UNSPECIFIED)}/>{t("persona.filterUnspecified")}</label>
          {groups.map(group=>{
            const rows=entries.filter(x=>x.group===group.id&&match(x.id)&&(!items.length||counts[key][x.id]||selected.includes(x.id)));
            if(!rows.length)return null;
            return <details key={group.id} open={search?true:undefined} className="rounded border border-white/10">
              <summary className="text-[11px] px-2 py-1.5 cursor-pointer font-medium">{t(`persona.group_${group.id}`)}</summary>
              {rows.map(x=><label key={x.id} className="flex gap-2 items-center text-xs px-2 py-1 cursor-pointer"><input type="checkbox" checked={selected.includes(x.id)} onChange={()=>toggle(x.id)}/><span className="flex-1">{label(x.id)}</span>{items.length>0&&<span className="opacity-60">{counts[key][x.id]??0}</span>}</label>)}
            </details>;
          })}
        </div>
      </div>}
    </div>;
  };
  return <div ref={ref} className="rounded-2xl border p-3 flex flex-col gap-3 relative z-20" style={{borderColor:"var(--border-glass)",backgroundColor:"var(--bg-elevated)"}} aria-label={t("persona.filters")}>
    <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
      {select("language",options(items.map(languageKey),v=>languageName(v,lang)))}
      {select("locale",options(languageItems.map(regionKey),v=>languageName(v,lang)))}
      {select("accent",options(regionItems.map(accentKey),v=>v))}
      {select("gender",labels(["female","male","neutral","androgynous"]))}
      {select("age",labels(["child","teen","young","adult","middle_aged","mature"]))}
      {multi("quality")}
      {multi("useCase")}
      {select("sort",labels(["name_asc","name_desc","newest","duration"]))}
    </div>
    <div className="flex justify-end gap-2">
      <button type="button" onClick={()=>{setOpen(null);onReset();}} className="rounded-xl border border-white/10 px-3 py-1.5 text-xs">{t("persona.filterReset")}</button>
      <button type="button" onClick={()=>{setOpen(null);onApply();}} className="rounded-xl border border-cyan-400/50 bg-cyan-500/10 px-3 py-1.5 text-xs text-cyan-200">{t("persona.filterApply")}</button>
    </div>
  </div>;
}
