import test from "node:test";
import assert from "node:assert/strict";
import {compactLanguageCodes} from "../src/utils/modelLanguageCodes.ts";
test("one compact list, four known codes, true count of remaining languages",()=>{
 const l=compactLanguageCodes(["de","EN","es","fr","ja","ko","pt","ru","zh"]);
 assert.deepEqual(l.visible,["DE","EN","ES","FR"]);assert.equal(l.more,5);
 assert.equal(l.codes.length,9);
});
test("deduplicates case and blanks but preserves regional codes",()=>{
 assert.deepEqual(compactLanguageCodes(["es","ES","es-ES","en-US",""]).codes,["es","es-es","en-us"]);
});
test("no fabricated languages when source is absent or empty",()=>{
 assert.deepEqual(compactLanguageCodes(undefined),{codes:[],visible:[],more:0});
 assert.deepEqual(compactLanguageCodes([]),{codes:[],visible:[],more:0});
});
