import test from "node:test";
import assert from "node:assert/strict";
import { compactSelectPlacement, filterCompactOptions, nextCompactOption } from "../src/utils/compactSelectPlacement.ts";
const r={width:135,left:80,right:215,top:50,bottom:82};
test("language menu matches its 135px trigger",()=>{const p=compactSelectPlacement(r,880,600);assert.equal(p.width,135);assert.equal(p.left,80);assert.equal(p.top(160),88)});
test("right edge stays visible",()=>{const p=compactSelectPlacement({...r,left:780,right:915},880,600);assert.equal(p.left+p.width,872)});
test("opens upward near bottom",()=>{const p=compactSelectPlacement({...r,top:540,bottom:572},880,600);assert.equal(p.top(140),394);assert.equal(p.maxHeight,320)});
test("narrow viewport clamps width and height",()=>{const p=compactSelectPlacement({...r,left:0,right:135},100,110);assert.equal(p.width,84);assert.equal(p.left,8);assert.ok(p.maxHeight<=36)});
test("explicit minimum is bounded and aligned",()=>{const p=compactSelectPlacement(r,880,600,200,"right");assert.equal(p.width,200);assert.equal(p.left,15)});

const items=[{value:"empty-local",label:"No models",disabled:true,group:"Local"},{value:"local:qwen",label:"Qwen",subtitle:"Spanish",group:"Local"},{value:"endpoint:a",label:"Remote",group:"External"}];
test("search preserves selected identifiers and groups",()=>{assert.deepEqual(filterCompactOptions(items,"spanish"),[items[1]]);assert.deepEqual(filterCompactOptions(items,"REMOTE"),[items[2]]);assert.deepEqual(filterCompactOptions(items,"missing"),[])});
test("keyboard navigation skips disabled and wraps",()=>{assert.equal(nextCompactOption(items,0,1),1);assert.equal(nextCompactOption(items,2,1),1);assert.equal(nextCompactOption(items,1,-1),2);assert.equal(nextCompactOption([items[0]],0,1),-1)});

test("prefer below keeps a usable scrollable menu underneath",()=>{const p=compactSelectPlacement({...r,top:400,bottom:432},880,600,0,"left",true);assert.equal(p.top(150),438);assert.equal(p.maxHeight,154);});
test("prefer below still flips when usable space is too short",()=>{const p=compactSelectPlacement({...r,top:540,bottom:572},880,600,0,"left",true);assert.equal(p.top(140),394);});
