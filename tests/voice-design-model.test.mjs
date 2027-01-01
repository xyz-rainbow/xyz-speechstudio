import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import {VOICE_DESIGN_MODELS,fetchVoiceDesignStatus,generateVoiceDesignPreview,saveVoiceDesignProfile} from "../src/services/voiceDesignApi.ts";

test("only the supported backend VoiceDesign model is advertised",()=>{
  assert.deepEqual(VOICE_DESIGN_MODELS.map(m=>[m.id,m.engine]),[["qwen3-1.7b-voicedesign","qwen"]]);
});
test("UI copy is engine-independent in ES and EN",()=>{
  for(const lang of ["es","en"]){const m=JSON.parse(fs.readFileSync(new URL("../src/i18n/locales/"+lang+".json",import.meta.url),"utf8")).voiceDesign;
    assert.ok(m.modelLabel&&m.runtimeUnavailable);assert.ok(!/Qwen/i.test(m.title+m.subtitle+m.notInstalledHint));}
});
test("existing status, preview and save request contract remains unchanged",async t=>{
  t.mock.method(globalThis,"fetch",async (url,opt)=>{
    if(url.endsWith("/status"))return new Response(JSON.stringify({model_id:VOICE_DESIGN_MODELS[0].id,installed:false,ready:false}));
    if(url.endsWith("/preview")){assert.deepEqual(JSON.parse(opt.body),{instructions:"test",language:"Spanish",sample_text:"sample"});return new Response(JSON.stringify({preview_id:"test",audio_url:"/audio",duration_s:2}));}
    if(url.endsWith("/save")){assert.equal(JSON.parse(opt.body).engine,"qwen");return new Response(JSON.stringify({profile:{id:"test"}}));}throw Error(url);
  });
  assert.equal((await fetchVoiceDesignStatus("http://localhost")).model_id,VOICE_DESIGN_MODELS[0].id);
  assert.equal((await generateVoiceDesignPreview("http://localhost",{instructions:"test",language:"Spanish",sample_text:"sample"})).preview_id,"test");
  assert.equal((await saveVoiceDesignProfile("http://localhost",{preview_id:"test",name:"test",language:"Spanish",sample_text:"sample",instructions:"test",engine:VOICE_DESIGN_MODELS[0].engine})).id,"test");
});