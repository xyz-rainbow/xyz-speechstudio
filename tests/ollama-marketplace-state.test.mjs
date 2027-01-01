import test from "node:test";
import assert from "node:assert/strict";
import {activeOllamaPull,canStartOllamaPull} from "../src/utils/ollamaMarketplaceState.ts";

test("download requires an actual reachable provider, not merely installed executable",()=>{
 const base="http://localhost:3000";
 assert.equal(canStartOllamaPull(base,null,false,false,null),false);
 assert.equal(canStartOllamaPull(base,{reachable:false},false,false,null),false);
 assert.equal(canStartOllamaPull(base,{reachable:true},false,false,null),true);
 assert.equal(canStartOllamaPull("",{reachable:true},false,false,null),false);
});
test("pending connectivity check or existing download cannot start duplicate download",()=>{
 const base="http://localhost:3000", provider={reachable:true};
 assert.equal(canStartOllamaPull(base,provider,true,false,null),false);
 assert.equal(canStartOllamaPull(base,provider,false,true,null),false);
 for(const status of ["queued","downloading"])assert.equal(canStartOllamaPull(base,provider,false,false,{status}),false);
 for(const status of ["completed","failed","cancelled"])assert.equal(canStartOllamaPull(base,provider,false,false,{status}),true);
});
test("restores ongoing pull when marketplace reopens, not an old terminal job",()=>{
 const jobs=[{status:"failed",job_id:"old"},{status:"downloading",job_id:"new"}];
 assert.equal(activeOllamaPull(jobs),jobs[1]);
 assert.equal(activeOllamaPull([jobs[0]]),null);
});
