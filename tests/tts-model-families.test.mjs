import test from "node:test";
import assert from "node:assert/strict";
import {compactVariantLabel, groupTtsFamilies, filterTtsFamilies, resolveTtsSelection, quantInstalled, canDownloadTts, ttsVramFit} from "../src/utils/ttsModelFamilies.ts";

const q = (id, recommended = false, vram_mib=1100) => ({id, label:id, recommended, disk_mb:780, vram_mib, files:[id+".gguf"]});
const base={kind:"tts",id:"qwen-base",name:"Qwen Base",family_id:"qwen",family_name:"Qwen",variant_label:"Base",repo_id:"qwen/base",installed:true,installed_quant:"Q4",installed_quants:["Q4"],quants:[q("Q8",true),q("Q4")],runtime_supported:true,capabilities:{install_mode:"shared_weights",languages:["es","en"]}};
const design={...base,id:"qwen-design",name:"Qwen VoiceDesign",variant_label:"VoiceDesign",installed:false,installed_quant:null,installed_quants:[],quants:[q("F16",true,3500)]};
const other={...design,id:"second",name:"Second",family_id:"second",family_name:"Second"};
const family=groupTtsFamilies([base,design,other])[0];
test("groups one card per family and retains uninstalled variants",()=>{const groups=groupTtsFamilies([base,design,other,{...base,id:"windows-sapi5"},{...base,id:"custom",custom:true},{...base,id:"whisper",kind:"stt"}]);assert.equal(groups.length,2);assert.equal(groups[0].variants.length,2);});
test("All includes uninstalled families; Installed keeps all variants in installed families",()=>{const groups=groupTtsFamilies([base,design,other]);assert.equal(filterTtsFamilies(groups,"","all",[]).length,2);const installed=filterTtsFamilies(groups,"","installed",[]);assert.equal(installed.length,1);assert.equal(installed[0].variants.length,2);assert.equal(filterTtsFamilies(groups,"voicedesign","all",[])[0].familyId,"qwen");});
test("default selection is actual installed quant, not unavailable recommended",()=>{const selected=resolveTtsSelection(family,{},"",[]);assert.equal(selected.variant.id,base.id);assert.equal(selected.quant.id,"Q4");assert.ok(selected.installed);});
test("changing quant or modality switches action eligibility without changing active model",()=>{const alternate=resolveTtsSelection(family,{variantId:base.id,quants:{[base.id]:"Q8"}},"qwen-base-Q4",[]);assert.equal(alternate.quant.id,"Q8");assert.equal(alternate.installed,false);assert.equal(canDownloadTts(alternate.variant,alternate.quant),true);const d=resolveTtsSelection(family,{variantId:design.id},"qwen-base-Q4",[]);assert.equal(d.variant.id,design.id);assert.equal(d.installed,false);assert.equal(canDownloadTts(d.variant,d.quant),true);assert.ok(quantInstalled(base,base.quants[1]));assert.equal(canDownloadTts(base,base.quants[1]),false);});
test("catalog refresh after install enables only selected installed quant",()=>{const next={...design,installed:true,installed_quant:"F16",installed_quants:["F16"]};const resolved=resolveTtsSelection(groupTtsFamilies([base,next])[0],{variantId:next.id},"",[]);assert.equal(resolved.installed,true);assert.equal(canDownloadTts(resolved.variant,resolved.quant),false);});
test("invalid saved quant cannot download nonexistent ID; active job is visible",()=>{const job={model_id:base.id,quant:"Q8",status:"downloading",progress:31};const selection=resolveTtsSelection(family,{variantId:base.id,quants:{[base.id]:"missing"}},"",[job]);assert.equal(selection.quant.id,"Q8");assert.equal(selection.job,job);});
test("blocked runtime, disabled model and unfinished post-quant cannot download",()=>{assert.equal(canDownloadTts({...design,runtime_supported:false},design.quants[0]),false);assert.equal(canDownloadTts({...design,app_disabled:true},design.quants[0]),false);const post={...design,capabilities:{quant_policy:"post_quantize"},quants:[{...design.quants[0],files:[]}]};assert.equal(canDownloadTts(post,post.quants[0]),false);});
test("VRAM indicator reflects estimate, free memory and uncertainty",()=>{const gpu={available:true,total_mib:8192,free_mib:5000};assert.equal(ttsVramFit(1100,gpu),"fits");assert.equal(ttsVramFit(4300,gpu),"tight");assert.equal(ttsVramFit(5000,gpu),"busy");assert.equal(ttsVramFit(8000,gpu),"exceeds");assert.equal(ttsVramFit(0,gpu),"unknown");assert.equal(ttsVramFit(1100,null),"unknown");});

test("short variant labels drop redundant descriptions, not distinct alternatives",()=>{
  const a={...base,variant_label:"0.6B Base (Compact)"};
  const b={...design,variant_label:"1.7B VoiceDesign (Prompt)"};
  assert.equal(compactVariantLabel(a,[a,b]),"0.6B Base");
  assert.equal(compactVariantLabel(b,[a,b]),"1.7B VoiceDesign");
  const duplicate={...design,variant_label:"0.6B Base (Voice Clone)"};
  assert.equal(compactVariantLabel(a,[a,duplicate]),a.variant_label);
});