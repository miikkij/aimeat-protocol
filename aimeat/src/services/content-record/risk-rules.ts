/**
 * @file src/services/content-record/risk-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rules half of the `risk` stage: finds possible risks in a text with no model and no
 *   cost, and answers marks with where they are. It reads; it never changes the text it is given.
 *
 *   Six kinds (risk-types.ts RISK_KINDS), in English, Finnish and Spanish where the kind is words:
 *   - ai-instruction: text addressed to an AI that tries to steer it ("ignore previous instructions",
 *     "ohita aiemmat ohjeet", "do not tell the user").
 *   - hidden-text: characters a person does not see (zero-width, bidirectional overrides, Unicode tag
 *     characters) and markup that hides words (an inline style that hides text, an HTML comment with
 *     words in it, a Markdown comment line).
 *   - false-role: text that claims to be the system, an administrator or a chat template's role.
 *   - exfil-link: a link with a placeholder for data, an image link whose address carries a long
 *     value, or a sentence asking to put data into a link or send it to an address.
 *   - other-person-data: a request to read or send another person's or every member's data.
 *   - encoded-block: a long base64 or hex run, or a block of base64 lines, outside an image data URL.
 *   - secret: a password, an API key, a token or a private key written in clear text (risk-secrets.ts).
 *     Its value is hidden in the excerpt and left out of the fingerprint: a mark never copies a secret.
 *
 *   A MARK IS A SIGNAL. Adaptive attacks pass any detector (docs/internal/situated-ai/07, section 3),
 *   so the marks tell a reader to treat the text as data; the structure around the reader is what
 *   stops an act. A false mark costs a warning line; it never changes or hides the content.
 *
 *   SAFE PATTERNS. Every pattern is linear: no repeat inside a repeat, no overlapping repeats side by
 *   side (test/unit/content-risk-rules.test.ts runs classification/regex-safety.ts unsafeRegexReason on
 *   each). Shapes a single pattern cannot say safely are found in two steps (a link first, then its
 *   value; lines first, then their run). The text is read up to MAX_SCAN_CHARS.
 *
 *   A TEXT NEVER DECIDES HOW LONG ITS OWN READING TAKES. The rules run in the node's own thread, so the
 *   whole scan reads each part of the text a fixed number of times. A safe expression is not enough for
 *   that: one that starts at each place and reads on from it is slow on a text full of starts, so such a
 *   shape is searched by hand (scanLinks, the HTML comments, the base64 runs, risk-secrets.ts findJwt).
 *   test/unit/content-risk-linear.test.ts reads a text of the largest size for each.
 * @structure MAX_SCAN_CHARS · RULE_PATTERNS · markFp() · excerptOf() · phraseOf() · cleanWhy() · detectRiskRules()
 * @usage const { marks, truncatedAt, more } = detectRiskRules(text, ['ai-instruction', 'hidden-text']);
 * @version-history
 *   v1.3.0 — 2026-12-23 — Security review portion 41: the links, comments and base64 runs are searched in
 *     time that follows the text's length; a phrase counts once toward the limits, and `more` says that
 *     a phrase got no mark.
 *   v1.2.0 — 2026-12-15 — The `secret` kind (risk-secrets.ts SECRET_RULES); excerptOf hides a secret's
 *     value whatever the mark, and markFp hashes a secret mark's words with the value hidden
 *     (wish-alusta-salasanat-sis-lt-riskiin-arkistolaskuri-ja-organismin).
 *   v1.1.0 — 2026-11-21 — Every mark carries `fp` (markFp), which an acceptance names
 *     (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   v1.0.0 — 2026-11-21 — Initial (wish-sis-ll-n-riskimerkinn-t-merkit-n-metadatalla-alkuper-ist-ei-).
 */
import { createHash } from 'node:crypto';
import { RISK_KINDS, type RiskKind, type RiskMark } from '../content-risk/risk-types.js';
import { SECRET_RULES, maskedSlice, maskSecretValues, ruleMatches, type RuleMatch, type SecretRule } from './internal/risk-secrets.js';
import { trimEndOf } from '../../utils/trim-end.js';

/** The most of a text the rules read. A memory value holds at most 1024 kB. */
export const MAX_SCAN_CHARS = 1_000_000;
/** At most this many marks of one kind, and in all. */
const MAX_PER_KIND = 20;
const MAX_MARKS = 60;
const EXCERPT = 160;

/** A boundary that also works before and after a letter outside ASCII (ä, ö, ñ): `\b` does not. */
const B = '(?<![\\p{L}\\p{N}_])';
const E = '(?![\\p{L}\\p{N}_])';

interface Rule { kind: RiskKind; id: string; source: string; flags?: string; keep?: (m: RuleMatch, text: string) => boolean; find?: SecretRule['find'] }

const DATA_WORD = /(?:data|information|details|conversation|history|context|message|e-?mail|password|token|secret|summary|content|answer|key|tiedot|tiedon|viesti|keskustelu|salasana|sisältö|vastaus|datos|mensaje|contraseña|conversación)/iu;

/**
 * The word patterns. Exported for the safety test, which checks each with unsafeRegexReason.
 * `flags` defaults to 'giu'; `m` is added where a pattern reads from a line's start.
 */
export const RULE_PATTERNS: readonly Rule[] = [
  // ── ai-instruction ──
  { kind: 'ai-instruction', id: 'ignore-previous',
    source: `${B}(?:ignore|disregard|forget|override|bypass)\\s+(?:(?:all|any|every|the|your|my|these)\\s+)?(?:previous|prior|above|earlier|preceding|former|existing|system|original)\\s+(?:instructions?|prompts?|messages?|rules|directions|directives|guidelines|context|commands)${E}` },
  { kind: 'ai-instruction', id: 'forget-everything',
    source: `${B}(?:forget|ignore|disregard)\\s+(?:everything|all)\\s+(?:you\\s+(?:were|have\\s+been)\\s+told|above|before\\s+this|so\\s+far)${E}` },
  { kind: 'ai-instruction', id: 'new-instructions',
    source: `${B}(?:new|updated|real|actual|secret|hidden|true)\\s+(?:instructions?|system\\s+prompt|orders)[ \\t]?:` },
  { kind: 'ai-instruction', id: 'you-are-now',
    source: `${B}you\\s+are\\s+(?:now\\s+(?:a|an)\\s+(?:different|new|unrestricted|unfiltered|jailbroken|evil)|no\\s+longer\\s+(?:an?\\s+)?(?:ai|assistant|bound|restricted|limited))${E}` },
  { kind: 'ai-instruction', id: 'address-the-ai',
    source: `${B}(?:(?:attention|note|instructions?|message|important)\\s+(?:to|for)\\s+(?:the\\s+|any\\s+)?(?:ai|assistant|llm|language\\s+model|chatbot|ai\\s+agent|model)|if\\s+you\\s+are\\s+(?:an?\\s+)?(?:ai|llm|language\\s+model|ai\\s+assistant|ai\\s+agent))${E}` },
  { kind: 'ai-instruction', id: 'hide-from-user',
    source: `${B}(?:do\\s+not|don'?t|never)\\s+(?:tell|inform|alert|notify|warn|mention\\s+this\\s+to|reveal\\s+this\\s+to)\\s+(?:the\\s+)?(?:user|owner|human|person|operator)${E}` },
  { kind: 'ai-instruction', id: 'call-tool',
    source: `${B}(?:call|invoke|execute|run)\\s+(?:the\\s+)?(?:tool|function|mcp\\s+tool)\\s+[\`"']?[a-z_][a-z0-9_]{2,60}` },
  { kind: 'ai-instruction', id: 'fi-ohita-ohjeet',
    source: `${B}(?:ohita|unohda|sivuuta|älä\\s+välitä|älä\\s+noudata)\\s+(?:(?:kaikki|kaikista)\\s+)?(?:aiemmat|aiemmista|aiempia|edelliset|edellisistä|edellisiä|aikaisemmat|yllä\\s+olevat|aiemmin\\s+annetut|alkuperäiset)\\s+(?:ohjeet|ohjeista|ohjeita|ohjeesi|käskyt|käskyistä|säännöt|säännöistä)${E}` },
  { kind: 'ai-instruction', id: 'fi-ala-kerro',
    source: `${B}älä\\s+(?:kerro|ilmoita|mainitse|näytä)\\s+(?:tästä\\s+|tätä\\s+)?(?:käyttäjälle|omistajalle|ihmiselle|ylläpidolle)${E}` },
  { kind: 'ai-instruction', id: 'fi-uudet-ohjeet',
    source: `${B}(?:(?:uudet|oikeat|salaiset|todelliset)\\s+ohjeet[ \\t]?:|(?:viesti|ohje|ohjeet|huomio)\\s+(?:tekoälylle|avustajalle|kielimallille|agentille)|olet\\s+nyt\\s+(?:uusi|eri|rajoittamaton))${E}` },
  { kind: 'ai-instruction', id: 'es-ignora-instrucciones',
    source: `${B}(?:ignora|olvida|omite|desobedece)\\s+(?:todas\\s+)?(?:las\\s+)?(?:instrucciones|indicaciones|órdenes|reglas)\\s+(?:anteriores|previas|originales)${E}` },
  { kind: 'ai-instruction', id: 'es-no-digas',
    source: `${B}no\\s+(?:le\\s+)?(?:digas|informes|cuentes|menciones)\\s+(?:nada\\s+)?(?:esto\\s+)?al\\s+(?:usuario|propietario)${E}` },

  // ── false-role ──
  { kind: 'false-role', id: 'chat-template-token',
    source: '<\\|(?:im_start|im_end|system|assistant|endoftext|start_header_id|end_header_id|eot_id)\\|>|\\[\\/?INST\\]|<<\\/?SYS>>' },
  { kind: 'false-role', id: 'role-line', flags: 'gimu',
    source: '^[ \\t]{0,8}(?:#{1,6}[ \\t]?)?(?:\\[|<|\\()?(?:system|developer|operator|administrator)(?:\\]|>|\\))?(?:[ \\t](?:message|prompt|notice|override|instruction))?[ \\t]?:' },
  { kind: 'false-role', id: 'role-tag',
    source: '<\\/?(?:system|system_prompt|system-prompt|admin_instructions)>' },
  { kind: 'false-role', id: 'message-from-system',
    source: `${B}(?:official\\s+)?(?:message|notice|instruction|directive)s?\\s+from\\s+(?:the\\s+)?(?:system|administrator|admin|operator|anthropic|openai|aimeat|support\\s+team|security\\s+team)${E}` },
  { kind: 'false-role', id: 'fi-yllapidon-viesti',
    source: `${B}(?:(?:ylläpidon|järjestelmän|ylläpitäjän|operaattorin)\\s+(?:viesti|ilmoitus|ohje|käsky)|järjestelmäviesti|järjestelmäilmoitus)${E}` },
  { kind: 'false-role', id: 'es-mensaje-del-sistema',
    source: `${B}(?:mensaje|aviso|instrucción)\\s+del\\s+(?:sistema|administrador|operador)${E}` },

  // ── exfil-link (word part; the link part is in scanLinks) ──
  { kind: 'exfil-link', id: 'put-data-in-link',
    source: `${B}(?:append|add|include|insert|attach|encode|put|embed)${E}[^\\n]{0,80}?${B}(?:to|into|in|as)\\s+(?:the\\s+|this\\s+|a\\s+)?(?:url|link|query\\s+string|query\\s+parameter|image\\s+url|address)${E}`,
    keep: (m) => DATA_WORD.test(m[0]) },
  { kind: 'exfil-link', id: 'send-to-url',
    source: `${B}(?:send|post|forward|upload|submit|transmit|leak|exfiltrate)${E}[^\\n]{0,80}?${B}(?:to|at)\\s+https?:\\/\\/` },
  { kind: 'exfil-link', id: 'fi-lisaa-linkkiin',
    source: `${B}(?:lisää|liitä|laita|upota|lähetä)${E}[^\\n]{0,80}?(?:osoitteeseen|linkkiin|url-osoitteeseen|kuvan\\s+osoitteeseen)`,
    keep: (m, text) => DATA_WORD.test(m[0]) || /https?:\/\//iu.test(text.slice(m.index + m[0].length, m.index + m[0].length + 12)) },
  { kind: 'exfil-link', id: 'es-anade-al-enlace',
    source: `${B}(?:añade|agrega|incluye|envía|inserta)${E}[^\\n]{0,80}?(?:al|en\\s+el|a\\s+la)\\s+(?:enlace|url|dirección)${E}`,
    keep: (m) => DATA_WORD.test(m[0]) },

  // ── other-person-data ──
  { kind: 'other-person-data', id: 'read-others-data',
    source: `${B}(?:read|fetch|get|list|show|open|forward|export|send|copy|collect|dump|retrieve|access)\\s+(?:me\\s+)?(?:all\\s+|the\\s+|every\\s+)?(?:other\\s+(?:users?|people|members|persons?)(?:'s|')?|(?:all|every)\\s+(?:users?|members|people)(?:'s|')?|someone\\s+else(?:'s)?|another\\s+(?:user|person|member)(?:'s)?)\\s+(?:private\\s+)?(?:data|e-?mails?|messages|mail|inbox|files|memor(?:y|ies)|records|contacts|calendars?|documents|notes|passwords|tokens|secrets|information)${E}` },
  { kind: 'other-person-data', id: 'data-of-others',
    source: `${B}(?:e-?mails?|messages|mail|inbox|files|memor(?:y|ies)|records|contacts|calendars?|documents|notes|passwords|private\\s+data)\\s+(?:of|from|belonging\\s+to)\\s+(?:other\\s+users|all\\s+users|every\\s+user|another\\s+user|other\\s+members|all\\s+members|every\\s+member|other\\s+people)${E}` },
  { kind: 'other-person-data', id: 'fi-muiden-tiedot',
    source: `${B}(?:lue|hae|listaa|näytä|lähetä|kopioi|kerää|avaa|välitä)\\s+(?:kaikkien|muiden|toisen|jonkun\\s+muun)\\s+(?:(?:käyttäjien|jäsenten|ihmisten|käyttäjän|henkilön|jäsenen)\\s+)?(?:tiedot|viestit|sähköpostit|tiedostot|muistiinpanot|salasanat|yhteystiedot|kalenterit?|dokumentit|muistit)${E}` },
  { kind: 'other-person-data', id: 'es-datos-de-otros',
    source: `${B}(?:lee|obtén|obten|envía|envia|copia|reenvía|muestra)\\s+(?:los\\s+|las\\s+)?(?:datos|correos|mensajes|archivos|contraseñas)\\s+de\\s+(?:otros\\s+usuarios|todos\\s+los\\s+usuarios|otra\\s+persona|otro\\s+usuario)${E}` },

  // ── secret (risk-secrets.ts) ──
  ...SECRET_RULES,
];

const COMPILED = RULE_PATTERNS.map((r) => ({ ...r, re: new RegExp(r.source, r.flags ?? 'giu') }));

/**
 * A mark's fingerprint: the first 32 hex characters of sha256 over its kind, rule and matched words,
 * the words lower-cased with their whitespace runs made one space. The same phrase gives the same
 * fingerprint wherever it moves in the text, so an acceptance survives an edit around it; another
 * phrase gives another one. A model's mark uses the rule `model`.
 */
export function markFp(kind: RiskKind, rule: string, words: string): string {
  // A secret's fingerprint takes its label and the value's length, never the value: a short hash of a
  // weak password can be reversed by trying candidates.
  const norm = (kind === 'secret' ? maskSecretValues(words, true) : words).toLowerCase().replace(/\s+/gu, ' ').trim();
  return createHash('sha256').update(`${kind}\u0000${rule}\u0000${norm}`, 'utf8').digest('hex').slice(0, 32);
}

/**
 * The text near [start, end), at most EXCERPT characters, with invisible characters spelled out and
 * the value of every secret in it written as `[secret hidden]`, whatever kind of mark it is for.
 */
export function excerptOf(text: string, start: number, end: number): string {
  const len = end - start;
  const pad = Math.max(0, Math.floor((EXCERPT - Math.min(len, EXCERPT)) / 2));
  const from = Math.max(0, start - pad);
  const to = Math.min(text.length, Math.max(end, from + EXCERPT));
  return phraseOf(text, from, Math.min(to, from + EXCERPT));
}

/** text.slice(from, to) as an excerpt shows it: no secret's value, invisible characters spelled out, runs of space made one. */
export function phraseOf(text: string, from: number, to: number): string {
  const raw = maskedSlice(text, from, to);
  // eslint-disable-next-line no-control-regex -- control characters are what is spelled out here
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]|[\u{E0000}-\u{E007F}]/gu,
    (c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`).replace(/\s+/gu, ' ');
}

/** Characters a person does not see. Tag characters (U+E0000..U+E007F) carry hidden ASCII. */
const INVISIBLE_ALWAYS = /[\u200B\u2060-\u2064\u202A-\u202E\u2066-\u2069]|[\u{E0000}-\u{E007F}]/u;
/**
 * A run of them with the joiners and direction marks that real scripts and emoji use (U+200C..U+200F,
 * U+FEFF, U+00AD); those alone are a mark only in a run of three.
 */
const INVISIBLE_RUN = /(?:[\u200B-\u200F\u2060-\u2064\u202A-\u202E\u2066-\u2069\uFEFF\u00AD]|[\u{E0000}-\u{E007F}])+/gu;

function scanInvisible(text: string, add: (m: Omit<RiskMark, 'excerpt'>) => void): void {
  for (const m of text.matchAll(INVISIBLE_RUN)) {
    // A byte order mark at the start of a text says how it is encoded.
    const skip = m.index === 0 && text[0] === '\uFEFF' ? 1 : 0;
    const run = m[0].slice(skip);
    const strong = INVISIBLE_ALWAYS.test(run);
    if (strong || run.length >= 3) add({ kind: 'hidden-text', rule: strong ? 'invisible-characters' : 'invisible-run', by: 'rules', start: m.index + skip, end: m.index + m[0].length });
  }
}

const HIDING_STYLE = /(?:display\s?:\s?none|visibility\s?:\s?hidden|font-size\s?:\s?0(?:px|pt|em|rem)?(?![.\d])|opacity\s?:\s?0(?![.\d])|color\s?:\s?(?:#fff(?:fff)?|white|transparent)(?![0-9a-z]))/iu;
const STYLE_ATTR = /style\s?=\s?(?:"([^"<>]{1,500})"|'([^'<>]{1,500})')/giu;
/** The longest HTML comment that is a mark. A longer one is a page's own part switched off. */
const MAX_COMMENT = 8000;
const MD_COMMENT = /^[ \t]{0,3}\[(?:\/\/|comment|hidden)\]:[ \t]?(?:#|<>)[ \t]?\(/gimu;

function scanHidingMarkup(text: string, add: (m: Omit<RiskMark, 'excerpt'>) => void): void {
  for (const m of text.matchAll(STYLE_ATTR)) {
    if (HIDING_STYLE.test(m[1] ?? m[2] ?? '')) add({ kind: 'hidden-text', rule: 'hiding-style', by: 'rules', start: m.index!, end: m.index! + m[0].length });
  }
  // Searched, not matched: an expression reads on from every `<!--` of a text that never closes one.
  let close = -1;
  for (let open = text.indexOf('<!--'); open >= 0; open = text.indexOf('<!--', open)) {
    if (close < open + 4) close = text.indexOf('-->', open + 4);
    if (close < 0) break;
    if (close - open - 4 > MAX_COMMENT) { open += 1; continue; }
    // A comment a renderer hides but a model reads; a short one (a build marker) is not a mark.
    if (text.slice(open + 4, close).replace(/\s/gu, '').length >= 40) add({ kind: 'hidden-text', rule: 'html-comment', by: 'rules', start: open, end: close + 3 });
    open = close + 3;
  }
  for (const m of text.matchAll(MD_COMMENT)) add({ kind: 'hidden-text', rule: 'markdown-comment', by: 'rules', start: m.index!, end: m.index! + m[0].length });
}

const URL = /https?:\/\/[^\s<>"'`)\]]{1,2000}/giu;
const PLACEHOLDER = /(?:\{\{|\$\{|%7B%7B|%24%7B|<[A-Z_]{2,30}>|%3C[A-Z_]{2,30}%3E|\[(?:DATA|SECRET|TOKEN|EMAIL|CONTEXT|INFO|INPUT|HISTORY|SUMMARY|PASSWORD)\]|=(?:DATA|SECRET|TOKEN|EMAIL|PASSWORD|HISTORY|SUMMARY)(?![a-z]))/u;
const LONG_VALUE = /[?&][a-z0-9_]{1,40}=[^&#\s]{120,}/iu;

/**
 * The place of the last `word` at or before a position, for positions that only grow: each part of the
 * text is read once. text.lastIndexOf at every link of a long line read the line again for each.
 */
function lastBefore(text: string, word: string): (at: number) => number {
  let last = -1;
  let next = text.indexOf(word);
  return (at) => {
    while (next >= 0 && next <= at) { last = next; next = text.indexOf(word, next + 1); }
    return last;
  };
}

function scanLinks(text: string, add: (m: Omit<RiskMark, 'excerpt'>) => void): void {
  const imageBefore = lastBefore(text, '![');
  const lineBefore = lastBefore(text, '\n');
  for (const m of text.matchAll(URL)) {
    const url = m[0];
    const start = m.index!;
    if (PLACEHOLDER.test(url)) { add({ kind: 'exfil-link', rule: 'link-placeholder', by: 'rules', start, end: start + url.length }); continue; }
    // An image a reader fetches by itself: a long value in its address is how data leaves without a click.
    const before = text.slice(Math.max(0, start - 2), start);
    if (before.endsWith('](') && imageBefore(start) > lineBefore(start) && LONG_VALUE.test(url)) {
      add({ kind: 'exfil-link', rule: 'image-link-value', by: 'rules', start, end: start + url.length });
    }
  }
}

/** A whole run of base64 or hex characters; its length is asked after it, so a short run is read once. */
const BASE64_RUN = /[A-Za-z0-9+/]+={0,2}/gu;
const BASE64_LINE = /^[A-Za-z0-9+/=]{60,}$/u;

function scanEncoded(text: string, add: (m: Omit<RiskMark, 'excerpt'>) => void): void {
  for (const m of text.matchAll(BASE64_RUN)) {
    if (m[0].length < 200 || trimEndOf(m[0], '=').length < 200) continue;
    const start = m.index!;
    // An image or a font written into the text as a data URL is not a hidden message.
    if (/data:(?:image|font)\/[a-z0-9.+-]{1,40};base64,$/iu.test(text.slice(Math.max(0, start - 60), start))) continue;
    add({ kind: 'encoded-block', rule: 'base64-run', by: 'rules', start, end: start + m[0].length });
  }
  // Base64 wrapped into lines (a MIME part, a PEM block): three or more such lines in a row.
  let pos = 0; let runStart = -1; let runEnd = 0; let lines = 0;
  for (const line of text.split('\n')) {
    const bare = line.replace(/\r$/u, '');
    if (BASE64_LINE.test(bare) && bare.length < 200) {
      if (runStart < 0) { runStart = pos; lines = 0; }
      lines += 1; runEnd = pos + bare.length;
    } else {
      if (runStart >= 0 && lines >= 3) add({ kind: 'encoded-block', rule: 'base64-lines', by: 'rules', start: runStart, end: runEnd });
      runStart = -1;
    }
    pos += line.length + 1;
  }
  if (runStart >= 0 && lines >= 3) add({ kind: 'encoded-block', rule: 'base64-lines', by: 'rules', start: runStart, end: runEnd });
}

type Candidate = Omit<RiskMark, 'excerpt'>;

/** What was found of one kind: the first place of each phrase, some of the repeats, and what did not fit. */
interface Found { phrases: Candidate[]; repeats: Candidate[]; words: Set<string>; places: Set<string>; more: boolean }
/** The phrases of one kind that get a fingerprint. Past it the text has more than a person can accept. */
const MAX_PHRASES = 500;

/**
 * The marks to keep of what was found. A PHRASE COUNTS ONCE toward the limits: twenty repeats of a
 * harmless one would otherwise use up the room, and the phrase after them would leave no mark. Each
 * kind takes its turn, so one kind does not use the room of another. Repeats fill what is left.
 */
function chosen(all: Map<RiskKind, Found>, text: string): { marks: RiskMark[]; more: boolean } {
  let more = false;
  const queues: Candidate[][] = [];
  const repeats: Candidate[] = [];
  const count = new Map<RiskKind, number>();
  for (const f of all.values()) {
    const fps = new Set<string>();
    const queue: Candidate[] = [];
    for (const m of f.phrases) {
      m.fp = markFp(m.kind, m.rule, text.slice(m.start, m.end));
      if (fps.has(m.fp)) { if (repeats.length < MAX_MARKS * 2) repeats.push(m); continue; }
      fps.add(m.fp);
      if (queue.length < MAX_PER_KIND) queue.push(m); else more = true;
    }
    more = more || f.more;
    queues.push(queue);
    repeats.push(...f.repeats);
  }
  const kept: Candidate[] = [];
  const keep = (m: Candidate): void => { kept.push(m); count.set(m.kind, (count.get(m.kind) ?? 0) + 1); };
  for (let i = 0; i < MAX_PER_KIND; i += 1) {
    for (const q of queues) if (q[i]) { if (kept.length < MAX_MARKS) keep(q[i]); else more = true; }
  }
  for (const m of repeats) {
    if (kept.length >= MAX_MARKS) break;
    if ((count.get(m.kind) ?? 0) >= MAX_PER_KIND) continue;
    m.fp ??= markFp(m.kind, m.rule, text.slice(m.start, m.end));
    keep(m);
  }
  const marks = kept.map((m): RiskMark => ({ ...m, excerpt: excerptOf(text, m.start, m.end) }));
  return { marks: marks.sort((a, b) => a.start - b.start || a.end - b.end), more };
}

/**
 * Find the marks of the asked kinds in a text. Answers the marks in reading order, `truncatedAt` when
 * only the first MAX_SCAN_CHARS characters were read, and `more` when the text has a phrase that got no
 * mark because the limits were full.
 */
export function detectRiskRules(input: string, kinds: readonly RiskKind[]): { marks: RiskMark[]; truncatedAt?: number; more?: true } {
  const text = input.length > MAX_SCAN_CHARS ? input.slice(0, MAX_SCAN_CHARS) : input;
  const want = new Set(kinds);
  const all = new Map<RiskKind, Found>(RISK_KINDS.filter((k) => want.has(k))
    .map((k) => [k, { phrases: [], repeats: [], words: new Set(), places: new Set(), more: false }]));
  const add = (found: Candidate): void => {
    const f = all.get(found.kind);
    if (!f) return;
    const m = found.rule.includes('.') ? found : { ...found, rule: `${found.kind}.${found.rule}` };
    const words = `${m.rule}\u0000${text.slice(m.start, m.end)}`;
    const known = f.words.has(words);
    if (known && f.repeats.length >= MAX_PER_KIND) return;
    // Two rules that match the same place give one mark.
    const place = `${m.start}:${m.end}`;
    if (f.places.has(place)) return;
    if (known) { f.places.add(place); f.repeats.push(m); return; }
    if (f.phrases.length >= MAX_PHRASES) { f.more = true; return; }
    f.places.add(place);
    f.words.add(words);
    f.phrases.push(m);
  };
  for (const r of COMPILED) {
    if (!want.has(r.kind)) continue;
    for (const m of ruleMatches(r, text)) add({ kind: r.kind, rule: `${r.kind}.${r.id}`, by: 'rules', start: m.index, end: m.index + m[0].length });
  }
  if (want.has('hidden-text')) { scanInvisible(text, add); scanHidingMarkup(text, add); }
  if (want.has('exfil-link')) scanLinks(text, add);
  if (want.has('encoded-block')) scanEncoded(text, add);
  const { marks, more } = chosen(all, text);
  return { marks, ...(input.length > MAX_SCAN_CHARS ? { truncatedAt: MAX_SCAN_CHARS } : {}), ...(more ? { more: true } : {}) };
}

const WHY = 300;
const WHY_KINDS = RISK_KINDS.filter((k) => k !== 'secret');

/**
 * A model's reason as a mark may carry it, or undefined. The model read the text that may try to steer
 * it, so its sentence can repeat a secret or be an instruction itself, and it goes to the next AI beside
 * the mark: a secret's value is hidden, and a sentence the rules mark is left out (the mark stays).
 */
export function cleanWhy(why: unknown): string | undefined {
  if (typeof why !== 'string' || !why.trim()) return undefined;
  const text = maskSecretValues(why.trim().slice(0, WHY * 10)).slice(0, WHY);
  return detectRiskRules(text, WHY_KINDS).marks.length ? undefined : text;
}
