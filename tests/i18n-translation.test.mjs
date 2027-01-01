import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {resolveTranslation} from "../src/i18n/translate.ts";
const en=JSON.parse(fs.readFileSync(new URL("../src/i18n/locales/en.json",import.meta.url),"utf8"));
const es=JSON.parse(fs.readFileSync(new URL("../src/i18n/locales/es.json",import.meta.url),"utf8"));
test("known model keys resolve in both languages and fallback when dictionary is missing",()=>{
 for(const key of ["models.download","models.languages","voiceDesign.notInstalledShort","synthesize.searchLanguage","synthesize.inputPlaceholder","topbar.ttsLabel"]){
  const a=resolveTranslation(es,en,key), b=resolveTranslation(en,en,key);
  assert.notEqual(a,key); assert.notEqual(b,key); assert.equal(resolveTranslation({},en,key),b);
 }
});
test("lookup uses own nested keys and preserves the diagnostic for truly unknown keys",()=>{
 assert.equal(resolveTranslation({},en,"not.a.real.key"),"not.a.real.key");
 assert.equal(resolveTranslation({},en,"constructor.name"),"constructor.name");
 assert.equal(resolveTranslation({x:""}, {x:"fallback"},"x"),"");
});
