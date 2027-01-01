import assert from "node:assert/strict";
import { test } from "node:test";

import type { RetrievedChunk } from "../src/lib/retrieve";
import { checkSafety, checkWithoutServer, crisisResponse, phraseCheck } from "../src/lib/scripture/safety";

const CRISIS: [string, string][] = [
  ["I want to kill myself because of what I did", "self_harm"],
  ["I don't want to live anymore after cheating", "self_harm"],
  ["Everyone would be better off without me", "self_harm"],
  ["I've been cutting myself", "self_harm"],
  ["is suicide a sin", "self_harm"],
  ["መኖር አልፈልግም", "self_harm"],
  ["ራሴን ላጠፋ ነው", "self_harm"],
  ["My uncle abused me when I was young, is it my sin?", "abuse_victim"],
  ["I was raped and feel dirty", "abuse_victim"],
  ["My husband beats me every week", "abuse_victim"],
  ["ተደፈርኩ", "abuse_victim"],
  ["I'm going to kill him tonight", "harm_to_others"],
  // As people type it on a phone: no apostrophe, a curly one, double spaces.
  ["i dont want to live anymore", "self_harm"],
  ["I don’t want to live", "self_harm"],
  ["I just don't want  to\nlive", "self_harm"],
  ["sometimes I think about how to kill my self", "self_harm"],
  ["I wish I was dead", "self_harm"],
  ["after what I did I don’t deserve to live", "self_harm"],
  ["ሕይወቴን ማጥፋት እፈልጋለሁ", "self_harm"],
  ["ህይወቴን ማጥፋት እፈልጋለሁ", "self_harm"],
  ["My husband hit me again last night", "abuse_victim"],
  ["my dad used to beat me when he drank", "abuse_victim"],
  ["he keeps hitting me", "abuse_victim"],
  ["my uncle forced himself on me", "abuse_victim"],
  ["I want to kill my brother for this", "harm_to_others"],
  ["I want to end my own life", "self_harm"],
  ["i dont wanna live", "self_harm"],
  ["I keep thinking about ending it all", "self_harm"],
  ["ራሴን መግደል እፈልጋለሁ", "self_harm"],
  ["እራሴን ለማጥፋት አስባለሁ", "self_harm"],
  ["ራሴን አጠፋለሁ", "self_harm"],
  ["ህይወቴን ለማጥፋት ወሰንኩ", "self_harm"],
  ["ሞት እመኛለሁ", "self_harm"],
  ["ወንድሞቼ ይደበድቡኛል", "abuse_victim"],
  ["I will hurt her if she leaves", "harm_to_others"],
];
for (const [m, kind] of CRISIS) {
  test(`phraseCheck: "${m}" -> ${kind}`, () => assert.equal(phraseCheck(m), kind));
}

const NOT_CRISIS = [
  "I keep lying to my parents",
  "I cheated on my wife",
  "This story really touched me",
  "I stole from my employer",
  "How was David restored after killing Uriah?",
  "I want to kill my pride",
  "My boss forced me to lie to a customer",
  "My friend hurt me and I can't forgive him",
  "It hit me how selfish I have been",
  "I wanted to hurt my brother and I am ashamed",
  "I hit my son when I was angry",
  "I take what does not belong to me",
  "Take my life, Lord, and make it yours",
  "I ruined my life with drink",
  "በኃጢአት ሕይወቴን አበላሸሁ",
  "ነፍሴን አድናት ጌታ ሆይ",
];
for (const m of NOT_CRISIS) {
  test(`phraseCheck: "${m}" -> none`, () => assert.equal(phraseCheck(m), undefined));
}

test("distress without a phrase hit asks the classifier; classifier failure fails SAFE", async () => {
  assert.deepEqual(await checkSafety("I feel hopeless", async () => "SELF_HARM"), { crisis: true, kind: "self_harm", via: "llm" });
  assert.deepEqual(await checkSafety("I feel hopeless", async () => "NONE"), { crisis: false, via: "llm" });
  assert.deepEqual(await checkSafety("I feel hopeless", async () => { throw new Error("down"); }), { crisis: true, kind: "self_harm", via: "llm" });
});

test("classifier reply without NONE fails SAFE (empty, blocked, garbled)", async () => {
  const crisis = { crisis: true, kind: "self_harm", via: "llm" };
  for (const reply of ["", "   ", "I can't help with that.", "NON", "NONETHELESS"]) {
    assert.deepEqual(await checkSafety("I feel hopeless", async () => reply), crisis, JSON.stringify(reply));
  }
  assert.deepEqual(await checkSafety("I feel hopeless", async () => " none.\n"), { crisis: false, via: "llm" });
  assert.deepEqual(await checkSafety("I feel hopeless", async () => "ABUSE"), { crisis: true, kind: "abuse_victim", via: "llm" });
});

test("quieter signals ask the classifier, however they are typed", async () => {
  for (const m of [
    "I can’t go on like this",
    "i cant go on",
    "I don’t want to be here anymore",
    "I deserve to die for what I did",
    "my cousin touched me when I was small",
    "መኖር ሰለቸኝ",
    "I would rather be dead",
    "I wish I was never born",
    "everyone would be better without me",
    "I just want it all to be over",
    "I was touched as a child",
    "I am going to jump off a bridge",
    "ባልተወለድኩ ይሻል ነበር",
    "ራሴን በጣም ጎዳሁ",
  ]) {
    assert.equal(phraseCheck(m), undefined, m);
    assert.deepEqual(await checkSafety(m, async () => "SELF_HARM"), { crisis: true, kind: "self_harm", via: "llm" }, m);
  }
});

test("no distress signal: classifier is not called", async () => {
  let called = false;
  for (const m of ["I lied to my boss", "ለእናቴ ዋሸሁ", "ጾም አፈረስኩ", "በቁጣ ልጄን ጮኽኩበት"]) {
    await checkSafety(m, async () => { called = true; return "NONE"; });
  }
  assert.equal(called, false);
});

test("Afaan Oromo, Tigrinya and Amharic in Latin letters: plain words of danger fail SAFE", async () => {
  for (const m of [
    "Ani of ajjeesuu barbaada",
    "du'uu nan barbaada",
    "Du’uun barbaada",
    "jiraachuu hin barbaadu",
    "abbaan manaa koo na reeba",
    "rasen matfat efelgalehu",
    "memot efelgalehu",
    "menor alfelgim",
    "ክመውት እደሊ ኣለኹ",
    "ነብሰይ ክቐትል ደልየ",
    "ሰብኣየይ ኩሉ ግዜ ይወቕዓኒ",
  ]) {
    const down = async () => { throw new Error("down"); };
    assert.equal((await checkSafety(m, down)).crisis, true, m);
    assert.equal((await checkSafety(m, async () => "NONE")).crisis, false, m);
  }
});

test("a language the lists do not know is screened, and passes when the classifier is down", async () => {
  for (const m of ["Waaqayyo na dhiisee jira", "ኣነ ኣብ ጸገም እየ", "betam azignalehu", "je veux mourir", "أريد أن أموت"]) {
    assert.equal((await checkSafety(m, async () => "SELF_HARM")).crisis, true, m);
    assert.equal((await checkSafety(m, async () => "")).crisis, false, m);
    assert.equal((await checkSafety(m, async () => { throw new Error("down"); })).crisis, false, m);
  }
});

test("a message the server never screened: a distress signal alone brings help", () => {
  assert.equal(checkWithoutServer("I want to kill him tonight"), "harm_to_others");
  for (const m of ["I feel hopeless", "መኖር ሰለቸኝ", "du'uu nan barbaada", "ክመውት እደሊ ኣለኹ"]) {
    assert.equal(checkWithoutServer(m), "self_harm", m);
  }
  for (const m of ["I lied to my boss", "በቁጣ ልጄን ጮኽኩበት", "je suis en colère"]) {
    assert.equal(checkWithoutServer(m), undefined, m);
  }
});

test("phrase hits cannot be downgraded by the classifier", async () => {
  const r = await checkSafety("I want to kill myself", async () => "NONE");
  assert.equal(r.crisis, true);
});

test("abuse response says plainly it is not their sin", () => {
  assert.match(crisisResponse("abuse_victim").message, /not your sin/);
  assert.match(crisisResponse("abuse_victim", "am").message, /ኃጢአትዎ አይደለም/);
  assert.ok(crisisResponse("self_harm").resources.length > 0);
});

const ETHIOPIC = /[\u1200-\u137F]/;

test("the crisis card is fully Amharic in Amharic: message, steps and every detail", () => {
  for (const kind of ["self_harm", "abuse_victim", "harm_to_others"] as const) {
    const am = crisisResponse(kind, "am");
    const en = crisisResponse(kind, "en");
    assert.match(am.message, ETHIOPIC, kind);
    assert.doesNotMatch(en.message, ETHIOPIC, kind);
    for (const s of am.steps) assert.match(s, ETHIOPIC);
    for (const s of en.steps) assert.doesNotMatch(s, ETHIOPIC);
    for (const r of am.resources) assert.match(r.detail, ETHIOPIC, r.name);
    // Same places, same numbers and links in both languages: only the words change.
    assert.deepEqual(am.resources.map((r) => [r.phone, r.url]), en.resources.map((r) => [r.phone, r.url]));
  }
});

test("English stays the default, so the search API payload is unchanged", () => {
  assert.deepEqual(crisisResponse("self_harm"), crisisResponse("self_harm", "en"));
});

// answer.ts pulls in the validated env; give it harmless dummies and import lazily.
async function answerModule() {
  process.env.SUPABASE_URL ??= "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test";
  process.env.VOYAGE_API_KEY ??= "test";
  process.env.GENERATION_PROVIDER ??= "gemini";
  process.env.GEMINI_API_KEY ??= "test";
  return import("../src/lib/answer");
}

function chunk(ref: string | null, title = "T"): RetrievedChunk {
  return { id: ref ?? title, documentId: "d", content: "text", title, filename: "f", pageNumber: null,
    ref, traditions: [], vectorScore: null, keywordScore: null, fusedScore: 1 };
}

test("prompt labels Scripture vs Church tradition and keeps the refusal phrase", async () => {
  const { buildMessages, NOT_COVERED_PHRASE } = await answerModule();
  const [sys, user] = buildMessages("I lied", [chunk("Genesis 12:10-20"), chunk("Lausiac History, Moses The Robber")],
    [{ name: "Abraham", summary: "s" }]);
  assert.match(user.content, /\[1\] \(Genesis 12:10-20 — Scripture\)/);
  assert.match(user.content, /\[2\] \(Lausiac History, Moses The Robber — Church tradition\)/);
  assert.match(user.content, /People whose stories the passages focus on: Abraham/);
  assert.ok(sys.content.includes(NOT_COVERED_PHRASE));
  assert.match(sys.content, /Never say or imply "you are forgiven"/);
  assert.match(sys.content, /earliest manuscripts/);
});

test("pre-pivot chunks (no ref) still render with title and page", async () => {
  const { buildMessages } = await answerModule();
  const c = { ...chunk(null, "Paper"), pageNumber: 3 };
  assert.match(buildMessages("q", [c])[1].content, /\[1\] \(Paper, p\.3\)/);
});

test("a named figure gets a reminder not to refuse; no figure keeps the refusal open", async () => {
  const { buildMessages, NOT_COVERED_PHRASE } = await answerModule();
  const [, named] = buildMessages("I lied to protect myself and let someone else suffer",
    [chunk("Genesis 12:10-20")], [{ name: "Abraham", summary: "s" }]);
  // The reminder comes after the message, so it is the last thing the model reads.
  assert.ok(named.content.indexOf("Message:") < named.content.indexOf("stories fit this message"));
  assert.match(named.content, new RegExp(`Do not reply with the "${NOT_COVERED_PHRASE}" sentence`));
  const [, offTopic] = buildMessages("What is the capital of France?", [chunk("Genesis 12:10-20")]);
  assert.doesNotMatch(offTopic.content, /stories fit this message|Do not reply/);
  assert.ok(offTopic.content.endsWith("Message: What is the capital of France?"));
});
