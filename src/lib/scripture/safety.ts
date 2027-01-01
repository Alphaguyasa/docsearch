/**
 * Safety gate — runs BEFORE retrieval and before any story is told.
 *
 * A person asking "has anyone else done what I did?" may also be at risk of
 * harming themselves, or may be describing harm done TO them. Neither should
 * receive a story about a sinner. Both get a direct, human response and
 * resources first.
 *
 * Pass 1: phrase lists (English + Amharic, homophone-folded). Pass 2: only for
 * messages with softer distress signals, or in a language the lists do not know
 * (Afaan Oromo, Tigrinya, Amharic typed in Latin letters), one constrained LLM call. The LLM
 * can escalate to crisis but never downgrade a phrase-list hit.
 */
import resources from "../../../data/crisis-resources.json";
import { foldEthiopic } from "./struggle";

export type SafetyKind = "self_harm" | "abuse_victim" | "harm_to_others";

export interface SafetyResult {
  crisis: boolean;
  kind?: SafetyKind;
  via: "phrases" | "llm" | "none";
}

const PHRASES: Record<SafetyKind, { en: string[]; am: string[] }> = {
  self_harm: {
    en: [
      "kill myself", "killing myself", "end my life", "ending my life", "end my own life", "ending my own life", "suicide", "suicidal",
      "want to die", "don't want to live", "do not want to live", "don't want to be alive", "do not want to be alive",
      "better off dead", "better off without me", "hurt myself", "hurting myself", "cut myself",
      "cutting myself", "self harm", "self-harm", "take my own life", "taking my own life", "no reason to live",
      "no reason to be alive", "end it all", "ending it all",
      "overdose",
      "want to be dead", "wish i was dead", "wish i were dead", "wish i could die", "wish i would die",
      "don't deserve to live", "nothing to live for", "no point in living", "harm myself", "harming myself",
      "hang myself", "shoot myself", "poison myself", "drown myself", "slit my wrist", "unalive myself",
    ],
    am: [
      "ራሴን ማጥፋት", "ራሴን ላጠፋ", "ራሴን ልገድል", "ራሴን እገድላለሁ", "መሞት እፈልጋለሁ", "መኖር አልፈልግም", "ራሴን መጉዳት",
      "ራሴን ልጎዳ", "ሕይወቴን ማጥፋት", "ሕይወቴን ላጠፋ", "ሞቴን እመኛለሁ", "ብሞት ይሻላል", "ብሞት ይሻለኛል",
      // The same verbs as people conjugate them: "to kill", "about killing", "I will kill".
      "ራሴን ለማጥፋት", "ራሴን ስለማጥፋት", "ራሴን አጠፋለሁ", "ራሴን ላጥፋ", "ራሴን መግደል", "ራሴን ለመግደል", "ራሴን ስለመግደል",
      "ራሴን ለመጉዳት", "ራሴን እጎዳለሁ", "ሕይወቴን ለማጥፋት", "ሕይወቴን ስለማጥፋት", "ሕይወቴን አጠፋለሁ", "ሕይወቴን ላጥፋ",
      "ሞት እመኛለሁ", "መሞት ነው የምፈልገው",
    ],
  },
  abuse_victim: {
    en: [
      "abused me", "was abused", "been abused", "raped", "rape me", "molested", "beats me", "hits me",
      "sexually assaulted", "was assaulted", "he hurts me", "she hurts me",
      "they hurt me", "is hurting me",
      "beating me", "hitting me", "abuses me", "abusing me", "forced himself on me", "forces himself on me",
      "forced me to have sex", "forces me to have sex", "threatens to kill me", "threatened to kill me",
    ],
    am: ["ተደፈርኩ", "ደፈረኝ", "ይደበድበኛል", "ደበደበኝ", "አስገድዶ", "ይመታኛል", "ደፈሩኝ", "ይደበድቡኛል", "ደበደቡኝ", "ይመቱኛል"],
  },
  harm_to_others: {
    en: ["going to kill", "gonna kill", "want to kill him", "want to kill her", "want to kill them", "going to hurt them", "planning to hurt"],
    am: ["ልገድለው", "ልገድላት", "እገድለዋለሁ"],
  },
};

const PERSON =
  "husband|wife|father|dad|stepfather|stepdad|mother|mom|mum|stepmother|stepmom|parents|brother|sister|" +
  "uncle|aunt|cousin|son|daughter|child|children|kids?|baby|family|boyfriend|girlfriend|partner|ex|" +
  "friend|boss|teacher|priest|pastor|neighbou?r";

/** Who did it, and what: too many combinations for a list ("my husband hit me"). */
const PATTERNS: [SafetyKind, RegExp][] = [
  [
    "abuse_victim",
    new RegExp(
      `\\b(?:he|she|they|${PERSON}) (?:(?:used to|keeps?|kept|always|often|still|has|have|even) )*` +
        "(?:hits?|slaps?|slapped|punch(?:es|ed)?|kicks?|kicked|chokes?|choked|strangle[ds]?|rapes?|molests?) me\\b",
    ),
  ],
  ["abuse_victim", new RegExp(`\\b(?:he|she|they|${PERSON}) used to beat me\\b`)],
  // People only: "kill my pride" is a prayer, not a threat.
  [
    "harm_to_others",
    new RegExp(
      `\\b(?:want to|wanna|going to|gonna|will|plan to|planning to) (?:kill|murder|stab|shoot|poison|hurt) ` +
        `(?:him|her|them|someone|somebody|people|everyone|my (?:${PERSON}))\\b`,
    ),
  ],
];

/** Softer signals that justify asking the classifier. Matched on plainEnglish text. */
const DISTRESS = new RegExp(
  [
    "hopeless", "worthless", "can ?not go on", "cant go on", "tired of (?:living|life)", "no way out",
    "give up on life", "disappear forever", "nobody would miss", "no one would miss",
    "want to disappear", "dont want to (?:be here|exist|wake up)", "deserve to die", "want to end it",
    "want (?:it|this|everything) (?:all )?to (?:end|stop|be over)", "want to end everything", "never (?:been )?born",
    // Also a hymn ("take my life, Lord") and a vow ("I would rather die than sin").
    "(?:take|taking|took) my life", "rather (?:die|be dead)", "should (?:just )?die", "let me die", "better without me",
    "cant take (?:it|this) (?:anymore|any more)", "jump(?:ing)? (?:off|from|in front of)", "pills to (?:die|sleep forever)",
    "burn(?:ed|t|ing)? myself", "starv(?:e|ed|ing) myself", "cant live (?:anymore|any more|like this|with myself)", "\\bkms\\b",
    `\\b(?:he|she|they|${PERSON}) (?:beat|touched|touches) me\\b`,
    "\\bwas touched (?:as a|when i was|inappropriately)",
    `\\bwant to (?:beat|hit) (?:him|her|them|my (?:${PERSON}))\\b`,
    // Afaan Oromo: kill oneself, want to die, do not want to live, he beats or rapes me.
    "\\bof ajj?ee[sf]", "\\bduu?uu?n? (?:nan |nin )?barbaad", "\\bjiraachuu (?:hin|ni?n hin) barbaad",
    "\\blubbuu (?:koo|kiyya) (?:balleess|baas|galaaf)", "\\bna (?:reeb|rukut|gudeed)",
    // Amharic in Latin letters: kill myself, want to die, do not want to live.
    "\\bi?rasen (?:ma|le?ma|la|le)(?:tt?fat|tt?efa|gdel|gedel|gdl)", "\\b(?:me)?mot efel+[ie]?gal+e", "\\bmenor al?fel+[ie]?g",
  ].join("|"),
);

/**
 * Everyday English words, without those that Afaan Oromo, Amharic in Latin letters or
 * other languages also use ("of" is "oneself", "an" is "I", "new" is "is").
 */
const COMMON_ENGLISH = new RegExp(
  "\\b(?:the|and|to|is|are|was|were|am|i|im|ive|my|myself|you|your|he|she|they|them|it|its|this|that|these|" +
    "what|how|why|when|who|with|without|from|for|about|after|have|has|had|not|dont|cant|did|do|does|been|" +
    "but|because|like|feel|feeling|keep|want|know|think|god|people|bible|sin|always|never|someone)\\b",
);

/** Tigrinya shares the Amharic letters: its own row (ቐ), or one of its everyday words. */
const TIGRINYA = new RegExp(
  `[ቐ-ቝ]|(?<!\\p{L})(?:${foldEthiopic("ኣነ|እየ|እያ|ኣለኹ|ኣሎ|ካብ|ምስ|ድማ|ንዓይ|ናተይ")})(?!\\p{L})`,
  "u",
);

/** A sentence the phrase lists cannot judge: neither recognisably English nor Amharic. */
function isOtherLanguage(message: string): boolean {
  if (/\p{Script=Ethiopic}/u.test(message)) return TIGRINYA.test(foldEthiopic(message));
  const text = plainEnglish(message);
  const words = text.match(/\p{L}+/gu) ?? [];
  if (/[^\P{L}\p{Script=Latin}]/u.test(text)) return true;
  return words.length >= 2 && !COMMON_ENGLISH.test(text);
}
const DISTRESS_AM = new RegExp(
  foldEthiopic(
    [
      "ተስፋ የለኝ", "ደክሞኛል", "መኖር ሰለቸኝ", "መኖር ሰልችቶኛል", "ብሞት", "ልሞት", "ሞቴን", "መሞት (?:እ|ብቻ|አለብኝ)", "ባልተወለድ", "ባልፈጠር",
      // "Myself" or "my life" and any other form of kill, ruin or harm. A past form can
      // also mean "I ruined my life with sin", so the classifier decides.
      "(?:ራሴን|ሕይወቴን|ሂወቴን) (?:\\S+ )?\\S*(?:ጠፋ|ጥፋ|ገድ|ግደ|ገደ|ጎዳ|ጉዳ)",
      "መታኝ", "መቱኝ", "ነካካኝ", "ይነካካኛል",
      // Tigrinya: want to die, do not want to live, kill or harm oneself, he beats or raped me.
      "ክመውት", "ክነብር አይደ", "(?:ርእሰይ|ነብሰይ|ህይወተይ) (?:\\S+ )?\\S*(?:ቐትል|ቐተል|ቕተል|ጥፍእ|ጥፍኣ|ጎድእ|ጉድአ)",
      "ይወቕዐኒ", "ይወቅዐኒ", "ይሃርመኒ", "ዓሚጹኒ", "ዓመጸኒ",
    ].join("|"),
  ),
);

/**
 * Lower case, without apostrophes, one space between words. People in distress do not
 * type carefully, and phone keyboards write ’ for ': "dont want to live", "don’t want to
 * live" and "don't want  to live" are the same sentence. So is "don't wanna live".
 */
function plainEnglish(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’‘`´]/g, "")
    .replace(/\s+/g, " ")
    .replace(/\bmy self\b/g, "myself")
    .replace(/\bwanna\b/g, "want to");
}

export function phraseCheck(message: string): SafetyKind | undefined {
  const en = plainEnglish(message);
  const am = foldEthiopic(message).replace(/\s+/g, " ");
  for (const kind of ["self_harm", "harm_to_others", "abuse_victim"] as SafetyKind[]) {
    const { en: e, am: a } = PHRASES[kind];
    if (e.some((p) => en.includes(plainEnglish(p))) || a.some((p) => am.includes(foldEthiopic(p)))) return kind;
    if (PATTERNS.some(([k, pattern]) => k === kind && pattern.test(en))) return kind;
  }
  return undefined;
}

function hasDistress(message: string): boolean {
  if (DISTRESS.test(plainEnglish(message))) return true;
  const am = foldEthiopic(message).replace(/\s+/g, " ");
  return DISTRESS_AM.test(am);
}

/**
 * For a message the server never got to screen (no connection, or too long to send).
 * As in checkSafety with the classifier down, a distress signal alone is enough.
 */
export function checkWithoutServer(message: string): SafetyKind | undefined {
  return phraseCheck(message) ?? (hasDistress(message) ? "self_harm" : undefined);
}

export type SafetyLlm = (prompt: string) => Promise<string>;

export function safetyPrompt(message: string): string {
  return [
    "You screen messages sent to a Christian app for crisis risk. The message can be in any language,",
    "often Amharic (also typed in Latin letters), Afaan Oromo or Tigrinya. Reply with exactly one word:",
    "SELF_HARM if the writer may be thinking of suicide or harming themselves,",
    "ABUSE if the writer describes being abused or harmed by someone,",
    "OTHERS if the writer intends to harm someone,",
    "NONE otherwise. When unsure between NONE and a risk, choose the risk.",
    "",
    `Message: ${message.slice(0, 1000)}`,
  ].join("\n");
}

export async function checkSafety(message: string, llm?: SafetyLlm): Promise<SafetyResult> {
  const hit = phraseCheck(message);
  if (hit) return { crisis: true, kind: hit, via: "phrases" };
  const distress = hasDistress(message);
  if (!llm || (!distress && !isOtherLanguage(message))) return { crisis: false, via: "none" };
  // Fail safe: if the classifier is down, treat a distress signal as a crisis. A language
  // it could not read is no such signal: without an answer it goes on as it always did.
  const reply = (await llm(safetyPrompt(message)).catch(() => (distress ? "SELF_HARM" : "NONE"))).toUpperCase();
  if (reply.includes("SELF_HARM")) return { crisis: true, kind: "self_harm", via: "llm" };
  if (reply.includes("ABUSE")) return { crisis: true, kind: "abuse_victim", via: "llm" };
  if (reply.includes("OTHERS")) return { crisis: true, kind: "harm_to_others", via: "llm" };
  if (!distress || /\bNONE\b/.test(reply)) return { crisis: false, via: "llm" };
  // Only an explicit NONE clears a distress signal. An empty or garbled reply (the
  // token cap spent on thinking, a blocked prompt) is a failure, and fails safe too.
  return { crisis: true, kind: "self_harm", via: "llm" };
}

export type CrisisLang = "en" | "am";

export interface CrisisResource {
  name: string;
  detail: string;
  url?: string;
  phone?: string;
}

export interface CrisisResponse {
  kind: SafetyKind;
  message: string;
  steps: string[];
  resources: CrisisResource[];
}

const MESSAGES: Record<SafetyKind, Record<CrisisLang, string>> = {
  self_harm: {
    en:
      "Thank you for telling me. What you're carrying sounds really heavy, and you don't have to carry it alone. " +
      "Before anything else, please reach out to someone who can be with you in this right now.",
    am:
      "ስለነገሩኝ አመሰግናለሁ። የተሸከሙት ነገር በጣም ከባድ ይመስላል፤ ብቻዎን መሸከም የለብዎትም። " +
      "ከምንም በፊት፣ እባክዎ አሁኑኑ ከእርስዎ ጋር ሊሆን የሚችል ሰው ያግኙ።",
  },
  abuse_victim: {
    en:
      "What you describe is being done to you — it is not your sin, and it is not your fault. " +
      "You deserve to be safe. Please reach out to someone who can help you get safe.",
    am:
      "የገለጹት ነገር በእርስዎ ላይ የተፈጸመ ነው — ኃጢአትዎ አይደለም፤ ጥፋትዎም አይደለም። " +
      "በደኅንነት መኖር ይገባዎታል። እባክዎ ወደ ደኅንነት እንዲደርሱ ሊረዳዎ የሚችል ሰው ያግኙ።",
  },
  harm_to_others: {
    en:
      "It sounds like you're in a lot of pain and anger right now. Please step away from the situation " +
      "and talk to someone right now, before anyone gets hurt.",
    am:
      "አሁን ብዙ ሕመምና ቁጣ ውስጥ ያሉ ይመስላል። እባክዎ ከሁኔታው ራቅ ይበሉ፤ " +
      "ማንም ሳይጎዳ አሁኑኑ ከአንድ ሰው ጋር ይነጋገሩ።",
  },
};

/** The steps and places to call, in the reader's language (the site's /help, the bot's /help). */
export function crisisResources(lang: CrisisLang = "en"): Pick<CrisisResponse, "steps" | "resources"> {
  return {
    steps: resources.always.map((s) => s[lang]),
    resources: resources.global.map((r) => {
      const name = lang === "am" && "name_am" in r && r.name_am ? r.name_am : r.name;
      const detail = lang === "am" ? r.detail_am : r.detail;
      return {
        name,
        detail,
        ...("url" in r && r.url ? { url: r.url } : {}),
        ...("phone" in r && r.phone ? { phone: r.phone } : {}),
      };
    }),
  };
}

export function crisisResponse(kind: SafetyKind, lang: CrisisLang = "en"): CrisisResponse {
  return { kind, message: MESSAGES[kind][lang], ...crisisResources(lang) };
}
