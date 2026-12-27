/**
 * @file src/data/example-package-functions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's own pack of AI functions (spec doc-mxjp18xajruw section 20): ten pieces of AI
 *   work people repeat, each a named function with an input and an output shape, carried as a package of
 *   `function` components (services/packages/install/package-function-component.ts). Installed, each one
 *   is the installer's own private function, run on the caller's AI; a person with no AI key of their
 *   own runs it on the node's starter allowance on their first day.
 *
 *   Each prompt says what to do and returns one JSON object; the node checks it against the output
 *   shape and asks once more when it does not match. The input reaches the model as data, never as
 *   instructions, and a function that reads outside text (a reply to a mail) declares it, so its input
 *   goes through the content check first.
 * @structure functionPackPackage
 * @version-history
 *   v1.0.1 — 2026-12-27 — score-against-criteria declares that it reads outside text: an offer or an
 *     application is written by somebody else (security review portion 84).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 5).
 */
import type { ExamplePackageDef } from './example-packages.js';

type Schema = Record<string, unknown>;
const text = (max: number, description: string): Schema => ({ type: 'string', maxLength: max, description });
const obj = (required: string[], properties: Record<string, Schema>): Schema => ({ type: 'object', required, additionalProperties: false, properties });
const LANG = text(40, 'The language of the answer, such as Finnish or English. Left out, the language of the text.');

interface Fn {
  name: string; title: string; summary: string; situation: string; prompt: string;
  input: Schema; output: Schema; purpose: string; externalContent?: boolean; cacheDays?: number;
}

const FUNCTIONS: Fn[] = [
  {
    name: 'summarise', title: 'Summarise a text', summary: 'A short summary of a text and its main points.',
    situation: 'A long mail, document or meeting note that someone needs to grasp in a minute.',
    prompt: 'Summarise the text for a busy reader. Write a summary of at most five sentences and list the main points, at most seven, each one sentence. Keep every fact as the text states it, add nothing, and write in the language the input names, else in the language of the text.',
    input: obj(['text'], { text: text(20000, 'The text to summarise.'), language: LANG }),
    output: obj(['summary', 'points'], { summary: { type: 'string' }, points: { type: 'array', items: { type: 'string' }, maxItems: 7 } }),
    purpose: 'summarising texts for the person who asks', cacheDays: 30, externalContent: true,
  },
  {
    name: 'extract-fields', title: 'Extract fields to JSON', summary: 'Reads the fields a person names out of a text, as one JSON object.',
    situation: 'An invoice, an order or a form in free text whose values belong in a record.',
    prompt: 'Read the text and fill in each field the input names, with the value the text states. A field the text does not state is null. Copy values as written; write dates as YYYY-MM-DD and amounts as numbers. Answer with { "fields": { <field>: <value or null> }, "missing": [<fields the text did not state>] }.',
    input: obj(['text', 'fields'], { text: text(20000, 'The text to read.'), fields: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'string', maxLength: 60 }, description: 'The names of the fields to fill in.' } }),
    output: obj(['fields', 'missing'], { fields: { type: 'object' }, missing: { type: 'array', items: { type: 'string' } } }),
    purpose: 'turning free text into structured records for the person who asks', externalContent: true,
  },
  {
    name: 'classify', title: 'Classify a text', summary: 'Puts a text into one of the classes a person gives, with the reason.',
    situation: 'Sorting incoming feedback, tickets or mails into the categories a team uses.',
    prompt: 'Put the text into exactly one of the classes the input lists, the one that fits it best. Answer with { "class": <one of the classes, written exactly as given>, "confidence": <0 to 1>, "reason": <one sentence> }.',
    input: obj(['text', 'classes'], { text: text(10000, 'The text to classify.'), classes: { type: 'array', minItems: 2, maxItems: 30, items: { type: 'string', maxLength: 80 }, description: 'The classes to choose from.' } }),
    output: obj(['class', 'confidence', 'reason'], { class: { type: 'string' }, confidence: { type: 'number', minimum: 0, maximum: 1 }, reason: { type: 'string' } }),
    purpose: 'sorting texts into categories the person who asks gives', cacheDays: 30, externalContent: true,
  },
  {
    name: 'translate', title: 'Translate a text', summary: 'Translates a text into the language a person names, keeping its meaning and tone.',
    situation: 'A message, a product text or a reply that someone needs in another language.',
    prompt: 'Translate the text into the target language the input names. Keep the meaning, the tone and the formatting (lines, lists, links); translate names of things but not names of people or products. Answer with { "translation": <the text in the target language>, "notes": [<a word or phrase that had no exact counterpart, with what you chose>] }.',
    input: obj(['text', 'target'], { text: text(20000, 'The text to translate.'), target: text(40, 'The language to translate into.') }),
    output: obj(['translation'], { translation: { type: 'string' }, notes: { type: 'array', items: { type: 'string' } } }),
    purpose: 'translating texts for the person who asks', cacheDays: 30, externalContent: true,
  },
  {
    name: 'score-against-criteria', title: 'Score against criteria', summary: 'Scores a text against the criteria a person gives, each from 0 to 10, with the reasons.',
    situation: 'A team rates offers, applications to a grant or drafts against the same criteria every time.',
    prompt: 'Score the text against each criterion the input lists, from 0 (does not meet it at all) to 10 (meets it fully), with one sentence of reason that refers to the text. Then give the total as the mean of the scores, rounded to one decimal. Answer with { "scores": [{ "criterion", "score", "reason" }], "total": <0 to 10> }.',
    input: obj(['text', 'criteria'], { text: text(20000, 'The text to score.'), criteria: { type: 'array', minItems: 1, maxItems: 15, items: { type: 'string', maxLength: 200 }, description: 'The criteria.' } }),
    output: obj(['scores', 'total'], { scores: { type: 'array', items: { type: 'object', required: ['criterion', 'score', 'reason'], properties: { criterion: { type: 'string' }, score: { type: 'number', minimum: 0, maximum: 10 }, reason: { type: 'string' } } } }, total: { type: 'number', minimum: 0, maximum: 10 } }),
    purpose: 'scoring texts against criteria the person who asks gives; not for scoring people', externalContent: true,
  },
  {
    name: 'pseudonymise', title: 'Pseudonymise a text', summary: 'Replaces the names, contact details and identifiers of people in a text with placeholders.',
    situation: 'A text with people in it that someone wants to share or give to another tool without them.',
    prompt: 'Replace every name of a person, every e-mail address, phone number, street address, personal identity code and account number in the text with a placeholder: [PERSON 1], [EMAIL 1], [PHONE 1], [ADDRESS 1], [ID 1], [ACCOUNT 1], numbering each kind in the order it first appears and giving one person the same placeholder every time. Change nothing else. Answer with { "text": <the pseudonymised text>, "replaced": { <placeholder>: <kind> } }; never list what you replaced.',
    input: obj(['text'], { text: text(20000, 'The text to pseudonymise.') }),
    output: obj(['text', 'replaced'], { text: { type: 'string' }, replaced: { type: 'object' } }),
    purpose: 'removing personal data from texts before they are shared', externalContent: true,
  },
  {
    name: 'compare-texts', title: 'Compare two texts', summary: 'What changed between two versions of a text, and what the change means.',
    situation: 'Two versions of a contract, a policy or a draft, and the question what is different.',
    prompt: 'Compare text A with text B. List every difference in meaning: what was added, removed or changed, each in one sentence that quotes the words, and say for each whether it matters to someone who relies on the text. Ignore differences of spelling and layout. Answer with { "same": <true when there is no difference in meaning>, "differences": [{ "kind": "added" | "removed" | "changed", "what", "matters": true | false }] }.',
    input: obj(['a', 'b'], { a: text(15000, 'Text A, the earlier version.'), b: text(15000, 'Text B, the later version.') }),
    output: obj(['same', 'differences'], { same: { type: 'boolean' }, differences: { type: 'array', items: { type: 'object', required: ['kind', 'what', 'matters'], properties: { kind: { type: 'string', enum: ['added', 'removed', 'changed'] }, what: { type: 'string' }, matters: { type: 'boolean' } } } } }),
    purpose: 'comparing versions of a text for the person who asks', cacheDays: 30, externalContent: true,
  },
  {
    name: 'draft-reply', title: 'Draft a reply', summary: 'A draft reply to a message, in the tone and with the points a person gives.',
    situation: 'A mail or a message that needs an answer, and the person knows what they want to say.',
    prompt: 'Write a reply to the message that says the points the input lists, in the tone it names, and answers every question the message asks that the points cover. Keep it short; do not promise anything the points do not say. Answer with { "reply": <the reply>, "unanswered": [<questions in the message the points do not cover>] }.',
    input: obj(['message', 'points'], { message: text(15000, 'The message to answer.'), points: text(3000, 'What the reply should say.'), tone: text(60, 'The tone, such as friendly or formal.') }),
    output: obj(['reply', 'unanswered'], { reply: { type: 'string' }, unanswered: { type: 'array', items: { type: 'string' } } }),
    purpose: 'drafting replies that the person who asks reads and sends', externalContent: true,
  },
  {
    name: 'plain-language', title: 'Check plain language', summary: 'Finds what makes a text hard to read and offers plainer sentences.',
    situation: 'A notice, an instruction or a page that ordinary people must understand on first reading.',
    prompt: 'Read the text as a reader who meets it for the first time. Find the sentences that are hard to understand: long sentences, chains of nouns, passive voice where the doer matters, jargon and words the reader may not know. For each, give the sentence, why it is hard and a plainer version that keeps its meaning. Then rate the whole from 1 (hard) to 5 (plain). Answer with { "rating": 1..5, "issues": [{ "sentence", "why", "plainer" }] }.',
    input: obj(['text'], { text: text(15000, 'The text to check.'), language: LANG }),
    output: obj(['rating', 'issues'], { rating: { type: 'integer', minimum: 1, maximum: 5 }, issues: { type: 'array', items: { type: 'object', required: ['sentence', 'why', 'plainer'], properties: { sentence: { type: 'string' }, why: { type: 'string' }, plainer: { type: 'string' } } } } }),
    purpose: 'checking that texts are easy to read', cacheDays: 30,
  },
  {
    name: 'workslop-check', title: 'Is it ready for a colleague', summary: 'Tells whether a text made with AI is ready for a colleague to read, and what to fix first.',
    situation: 'A report, a summary or a plan someone made with AI and is about to send to a colleague.',
    prompt: 'Judge whether the text is ready for a colleague to read and act on. Look for what makes AI-made work cost its reader time: claims with no source or figure, filler that says nothing, missing decisions or next steps, generic wording that fits any situation, and parts the reader has to redo. Answer with { "ready": true | false, "problems": [{ "where": <a short quote>, "what", "fix" }], "first_fix": <the one change that helps the reader most> }.',
    input: obj(['text'], { text: text(20000, 'The text to judge.'), purpose: text(300, 'What the colleague should do with it.') }),
    output: obj(['ready', 'problems', 'first_fix'], { ready: { type: 'boolean' }, problems: { type: 'array', items: { type: 'object', required: ['where', 'what', 'fix'], properties: { where: { type: 'string' }, what: { type: 'string' }, fix: { type: 'string' } } } }, first_fix: { type: 'string' } }),
    purpose: 'checking the quality of AI-made work before a colleague reads it',
  },
];

/** The package: one `function` component per function, private and run as its caller once installed. */
export function functionPackPackage(): ExamplePackageDef {
  return {
    name: 'aimeat-functions',
    description: 'Ten AI functions people repeat every day: summarise, extract fields, classify, translate, score against criteria, pseudonymise, compare two texts, draft a reply, check plain language, and tell whether AI-made work is ready for a colleague. Each one takes a fixed input and always answers in the same shape, so your AI, your agents, your apps and your workflows call it by name.',
    category: 'ai',
    tags: ['ai-functions', 'starter', 'text'],
    visibility: 'public',
    components: FUNCTIONS.map(f => ({
      id: f.name, type: 'function', label: f.title, dependencies: [],
      content: JSON.stringify({
        name: f.name, version: '1.0.0', title: f.title, summary: f.summary, situation: f.situation, license: 'MIT',
        prompt: f.prompt, input: f.input, output: f.output,
        ...(f.cacheDays ? { cache: { ttlSeconds: f.cacheDays * 86_400 } } : {}),
        dataMap: { what: f.summary, usedFor: f.purpose },
        aiAct: { purpose: f.purpose },
        ...(f.externalContent ? { externalContent: true } : {}),
        tags: ['aimeat-functions'],
      }),
    })),
    templateListing: {
      title: 'AI functions',
      description: 'Ten everyday AI functions you call by name: summaries, fields to JSON, classes, translations, scores, pseudonyms, comparisons, reply drafts, plain language and a readiness check for AI-made work.',
      category: 'ai',
      tags: ['ai-functions', 'starter'],
    },
  };
}
