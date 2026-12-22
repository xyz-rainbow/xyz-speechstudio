import { test } from "node:test";
import assert from "node:assert/strict";
import { haruContext, introducedName, rememberFacts, presetTemplate, blankMemory, readMemory } from "../src/lib/haruContext.ts";
import { HaruTurn } from "../src/lib/haruTurn.ts";

test("reusable names and roles survive a preset round trip without saving the caller", () => {
  const template = presetTemplate({ name: "Clara", language: "es", other_name: "Ana", situation: "Ana y {{assistant}} hablan con Anabel.", relationship: "Amiga de Ana" });
  assert.equal(template.other_name, undefined);
  const next = haruContext(template, { ...blankMemory, name: "Luz" });
  assert.equal(next.situation, "Luz y Clara hablan con Anabel.");
  assert.equal(next.relationship, "Amiga de Luz");
  assert.match(haruContext(template, blankMemory).situation, /cómo se llama/);
  assert.equal(introducedName("Hola, me llamo Álex."), "Álex");
  assert.equal(introducedName("Mi nombre es María José."), "María José");
  assert.equal(introducedName("¿Cómo me llamo?"), "");
  assert.equal(introducedName("Hola, soy de Sevilla."), "");
});

test("only user speech supplies a fact, corrections replace previous values", () => {
  const notes = rememberFacts("Mi perro se llama Leo", "Recuerda que mi perro se llama Bruno.");
  assert.equal(notes, "mi perro se llama Bruno");
  const next = haruContext({language:"es", name:"Clara", speak_first:true}, {...blankMemory,name:"Luz"}, [
    {role:"assistant",text:"Hola, mi perro se llama Leo."},
    {role:"user",text:notes},
    {role:"user",text:"¿Cómo se llama mi perro?"}
  ]);
  assert.match(next.situation,/Bruno/);
  assert.doesNotMatch(next.situation,/Leo|Hola/);
  assert.equal(next.speak_first,false);
  assert.ok(next.situation.length < 260);
  assert.deepEqual(readMemory("missing"),blankMemory);
});

test("sustained voice cancels playback once, isolated noises do not", () => {
  const gate = new HaruTurn();
  gate.reset(false);
  assert.equal(gate.input(.05,.085),false);
  assert.equal(gate.input(.001,.085),false);
  assert.equal(gate.output(.03,.133,"Hola"),false);
  assert.equal(gate.input(.03,.085),false);
  assert.equal(gate.input(.03,.085),true);
  assert.equal(gate.input(.03,.085),false);
  assert.equal(gate.output(.03,.133,"sigo"),true);
  gate.input(0,.36);
  gate.output(0,.27,"");
  assert.equal(gate.output(.03,.133,"Ahora"),false);
});

test("a resumed call waits for the caller and discards unsolicited greetings", () => {
  const gate = new HaruTurn();
  gate.reset(true);
  assert.equal(gate.output(.02,.13,"Hola."),true);
  gate.input(.04,.2);
  gate.input(0,.35);
  assert.equal(gate.output(.05,.13,"Buenos días."),true);
  assert.equal(gate.output(.03,.13,"Bruno."),false);
});

test("repeated questions without ASR punctuation do not override the speaker or repeat the pet fact", () => {
  const options = { language: "es", name: "Clara" };
  const memory = { name: "Alex", notes: "Mi perro se llama Bruno", learn: true };
  const context = haruContext(options, memory, [{role:"user", text:"Como se llama mi perro"}]);
  assert.equal(context.situation, "Sigues hablando con Alex. El perro de Alex se llama Bruno.");
  assert.equal(context.other_name, "Alex");
  assert.equal(context.name, "Clara");
});

test("steady fan noise releases the floor and a silent handoff unblocks", () => {
  const gate = new HaruTurn();
  gate.reset(true);
  for (let i=0; i<55; i++) gate.input(.012, .085);
  assert.equal(gate.speaking,false);
  assert.equal(gate.waitingForInput,false);
  assert.equal(gate.output(.03,.13,"Sigamos."),false);
  gate.reset(true);
  for (let i=0;i<49;i++) gate.input(0,.085);
  assert.equal(gate.waitingForInput,false);
  assert.equal(gate.output(.03,.13,"Hola."),true);
  assert.equal(gate.output(.03,.13,"Sigamos."),false);
});

test("allow brief model acknowledgements but block talking over the caller", () => {
  const gate = new HaruTurn();
  gate.reset(false);
  gate.input(.05,.2);
  assert.equal(gate.output(.03,.133," Mmm."),false);
  assert.equal(gate.output(.03,.133,""),false);
  assert.equal(gate.output(.03,.133,"Voy a hablar"),true);
  assert.equal(gate.output(.03,.133,"Ajá."),true);
});
