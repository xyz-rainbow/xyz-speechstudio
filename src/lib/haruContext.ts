import type { TranscriptTurn } from "./continuousCall";

type Params = Record<string, unknown>;
export type HaruMemory = { name: string; notes: string; learn: boolean };
export const blankMemory: HaruMemory = { name: "", notes: "", learn: false };

export function readMemory(key: string): HaruMemory {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "{}");
    return {
      name: typeof value.name === "string" ? value.name.slice(0, 48) : "",
      notes: typeof value.notes === "string" ? value.notes.slice(0, 320) : "",
      learn: value.learn === true,
    };
  } catch { return { ...blankMemory }; }
}

// Never infer a name from the assistant, a greeting, or an ambiguous "soy".
export function introducedName(text: string): string {
  const match = text.match(/(?:^|[.!?,]\s*)(?:me llamo|mi nombre es|my name is)\s+([\p{L}][\p{L}'’-]{1,30}(?:\s+[\p{L}][\p{L}'’-]{1,30})?)(?=\s*(?:[,.!]|$))/iu);
  return match?.[1] ?? "";
}

export function rememberFacts(previous: string, text: string) {
  const notes = previous.split("\n").filter(Boolean);
  for (const phrase of text.split(/[.!?\n]+/)) {
    const fact = phrase.trim().replace(/^(?:[^,]{1,30},\s*)?(?:recuerda que |remember that )?/i, "");
    const match = fact.match(/^(mi (?:perro|gato|mascota) se llama|my (?:dog|cat|pet)'s name is|me gusta|mi color favorito es|my favorite color is) (.{1,75})$/iu);
    if (!match) continue;
    const prefix = match[1].toLowerCase() + " ";
    const old = notes.findIndex(n => n.toLowerCase().startsWith(prefix));
    if (old >= 0) notes[old] = fact;
    else if ([...notes, fact].join("\n").length <= 320) notes.push(fact);
  }
  return notes.join("\n").slice(0, 320);
}

export function presetTemplate(params: Params) {
  const result = { ...params };
  const previous = String(params.other_name ?? "").trim();
  if (previous && !previous.includes("{")) {
    const escaped = previous.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
    for (const key of ["situation", "relationship", "persona"]) {
      if (typeof params[key] === "string") {
        result[key] = params[key].replace(new RegExp("(?<![\\p{L}\\p{N}])" + escaped + "(?![\\p{L}\\p{N}])", "gu"), "{{user}}");
      }
    }
  }
  delete result.other_name;
  return result;
}

export function haruContext(params: Params, memory: HaruMemory, recent?: readonly TranscriptTurn[]): Params {
  const spanish = String(params.language).startsWith("es");
  const name = memory.name.trim();
  const assistant = String(params.name || "Haru").trim();
  const user = name || (spanish ? "la otra persona" : "the caller");
  const vars: Record<string, string> = { user, assistant, language: String(params.language || "") };
  const render = (s: unknown) => String(s ?? "").replace(/\{\{(user|assistant|language)\}\}/g, (_, k) => vars[k]);
  const out: Params = { ...params, name: assistant, other_name: name, persona: render(params.persona), relationship: render(params.relationship) };
  const notes = memory.notes.trim().slice(0, 320);
  function describe(raw: string) {
    return raw.split("\n").filter(Boolean).map(line => {
      const pet = line.match(/^mi (perro|gato|mascota) se llama (.+)$/i);
      if (pet) return (pet[1].toLowerCase() === "mascota" ? "La " : "El ") + pet[1] + " de " + user + " se llama " + pet[2] + ".";
      if (/^me gusta /i.test(line)) return "A " + user + " le gusta " + line.slice(9) + ".";
      return user + ": " + line;
    }).join(" ");
  }
  const situation = render(params.situation);
  if (!recent) {
    out.situation = [situation, notes && describe(notes),
      !name && (spanish ? "Aún no sabes su nombre. Pregunta cómo se llama." : "Ask for the caller's name.")].filter(Boolean).join(" ");
    return out;
  }
  const messages = recent.filter(t => t.role === "user").map(t => t.text.trim());
  const latest = messages.at(-1);
  const reply = recent.filter(t => t.role === "assistant").at(-1)?.text.trim();
  const facts = messages.reduce(rememberFacts, notes);
  // Do not feed dialogue scripts or stale greetings back into a fresh session.
  const message = latest?.replace(/[.!]+$/, "") || "";
  const repeated = facts && (facts.toLowerCase().includes(message.toLowerCase()) ||
    /^(?:¿?c[oó]mo se llama mi (perro|gato|mascota)|what is my (dog|cat|pet)'s name)/i.test(message));
  const topic = !repeated && !introducedName(message) ? message.slice(0, 110) : "";
  const lastReply = !topic && !facts && reply && !/hola|buen[oa]s?|hello|my name|me llamo/i.test(reply) ? reply.slice(0, 70) : "";
  out.situation = [
    situation.slice(0, 175),
    spanish ? "Sigues hablando con " + user + "." : "Still speaking with " + user + ".",
    lastReply && assistant + ": " + lastReply,
    topic && user + ": " + topic,
    facts && describe(facts).slice(0, 210),
  ].filter(Boolean).join(" ");
  out.speak_first = false;
  return out;
}
