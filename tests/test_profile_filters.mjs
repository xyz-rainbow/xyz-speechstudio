import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filterVoiceProfiles, profileToFilterRecord, profileReferenceIndicator, profileSource,
} from "../src/utils/profileFilters.ts";
import { DEFAULT_PERSONA_FILTERS, UNSPECIFIED, languageKey, regionKey } from "../src/utils/personaFilters.ts";

const profile = (overrides = {}) => ({
  id: "local", name: "Álvaro", language: "Spanish", engine: "qwen",
  ref_audio_path: "ref.wav", ref_text: "La ciencia es interesante.", ref_duration_s: 9,
  spk_path: "", rvq_path: "", ready: true, source: "",
  created_at: 1700000000, updated_at: 1700000000, ...overrides,
});

test("profile facets preserve explicit language without inventing regional or voice attributes", () => {
  const local = profileToFilterRecord(profile());
  assert.equal(languageKey(local), "es");
  assert.equal(regionKey(local), "");
  assert.equal(local.accent, undefined);
  assert.equal(local.gender, undefined);
  assert.deepEqual(local.tags, []);
  assert.equal(local.useCases, undefined);
  const mexican = profileToFilterRecord(profile({ language: "es_mx" }));
  assert.equal(languageKey(mexican), "es");
  assert.equal(regionKey(mexican), "es-MX");
  assert.equal(languageKey(profileToFilterRecord(profile({ language: "Auto" }))), "");
});

test("Downloaded uses persisted provenance, not inferred names or source voice_design", () => {
  assert.equal(profileSource(profile({ source: "persona_download" })), "downloaded");
  assert.equal(profileSource(profile({ name: "Maya (Persona)" })), "local");
  assert.equal(profileSource(profile({ source: "voice_design" })), "local");
});

test("source, language, unknown facets, search and sort use the common filter pipeline", () => {
  const rows = [
    profile({ id: "a" }),
    profile({ id: "b", name: "Berta", source: "persona_download", language: "en-GB", created_at: 1800000000, engine: "xtts", ref_text: "Welcome" }),
  ];
  const all = ["local", "downloaded"];
  const ids = (sources, q, filters = {}) =>
    filterVoiceProfiles(rows, sources, q, { ...DEFAULT_PERSONA_FILTERS, ...filters }).map(p => p.id);
  assert.deepEqual(ids(["downloaded"], ""), ["b"]);
  assert.deepEqual(ids(["local"], ""), ["a"]);
  assert.deepEqual(ids([], ""), []);
  assert.deepEqual(ids(all, "alvaro"), ["a"]);
  assert.deepEqual(ids(all, "ciencia"), ["a"]);
  assert.deepEqual(ids(all, "xtts"), ["b"]);
  assert.deepEqual(ids(all, "", { language: "en", locale: "en-GB" }), ["b"]);
  assert.deepEqual(ids(all, "", { locale: UNSPECIFIED }), ["a"]);
  assert.equal(ids(all, "", { gender: UNSPECIFIED, quality: [UNSPECIFIED], useCase: [UNSPECIFIED] }).length, 2);
  assert.deepEqual(ids(all, "", { quality: ["natural"] }), []);
  assert.deepEqual(ids(all, "", { sort: "newest" }), ["b", "a"]);
  assert.deepEqual(ids(all, "", { sort: UNSPECIFIED }), ["a", "b"]);
});

test("reference indicator reflects metadata and engine requirements, not acoustic quality", () => {
  assert.deepEqual(profileReferenceIndicator(profile()), { color: "green", reason: "referenceReady" });
  assert.equal(profileReferenceIndicator(profile({ ref_audio_path: "" })).color, "red");
  assert.equal(profileReferenceIndicator(profile({ ref_duration_s: undefined })).color, "yellow");
  assert.equal(profileReferenceIndicator(profile({ engine: "f5", ref_text: "" })).reason, "referenceTranscriptRequired");
  assert.equal(profileReferenceIndicator(profile({ ref_text: "" })).reason, "referenceTranscriptRecommended");
  assert.equal(profileReferenceIndicator(profile({ ready: false })).reason, "referenceNotBuilt");
  assert.equal(profileReferenceIndicator(profile({ ref_duration_s: 20 })).color, "green");
  assert.equal(profileReferenceIndicator(profile({ ref_duration_s: 20, engine: "f5" })).reason, "referenceDurationLimit");
});

test("downloaded profile retains catalog facets without inventing legacy attributes", () => {
  const downloaded=profile({id:"dl",source:"persona_download",persona_metadata:{
    locale:"es-PE",gender:"female",accent:"peruvian",tags:["Warm","Young"],use_cases:["audiobooks"]
  }});
  const local=profile({id:"local"});
  const result=filterVoiceProfiles([local,downloaded],["downloaded"],"",{
    ...DEFAULT_PERSONA_FILTERS,language:"es",locale:"es-PE",accent:"peruvian",gender:"female",
    age:"young",quality:["warm"],useCase:["audiobooks"],
  });
  assert.deepEqual(result.map(p=>p.id),["dl"]);
});
