/**
 * @file public/views/appcat/app-search.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Finding a ready app from what a person writes, over the listing rows the catalogue has
 *   already loaded (store.js reads every page of GET /v1/apps, so this covers the whole catalogue).
 *   Pure functions: the Apps page, the create dialog and the home's ideas read the same answers, and the
 *   unit test imports the file as it is.
 *
 *   What is read: the name, the file name, the tags and every description the app has in any language,
 *   whatever language the reader uses. An app described in one language is found from the other two
 *   through the word rows of app-words.js.
 *
 *   How two words are compared: both are folded (lower case, no diacritics) and shortened to a rough
 *   stem that fits Finnish, English and Spanish inflection: a doubled letter counts as one, `nt` as `n`
 *   (seuranta, seurannan), and one case or plural ending is taken off. Two stems match when they are
 *   the same, when one begins the other, when only their last vowel differs (peli, pelejä), or when a
 *   Finnish compound ends with the word (myyntilasku, lasku). The stems are for comparing only and are
 *   never shown.
 *
 *   Order of the results: how many of the written words an app matches, then where they matched (the
 *   name before a tag before a description), then how much the app is used. An app that looks like a
 *   trial comes after the others. The signs of a trial are fields the row already has: the category or a
 *   tag that says demo or test, a trial word in the name, no description, no picture, hardly any opens.
 *   Nothing is hidden by it.
 * @structure fold(text) · wordsOf(text) · stemOf(word) · matchWord(q, a) · conceptsOf(stem) · searchApps(sentence, apps) ·
 *   readyAppsFor(sentence, apps, limit) · looksLikeTrial(app, words) · usageScore(app) · browseOrder(apps)
 * @usage
 *   import { readyAppsFor } from '../appcat/app-search.js';
 *   const ready = readyAppsFor('asiakkaiden ja tarjousten seuranta tiimille', cat.all); // rows, best first, at most 3
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial: the search of the new Apps view (Jouni, 2026-12-26).
 */
import { CONCEPTS } from './app-words.js';

/** Words that say nothing about the need, folded, in the three languages of the site. */
const STOP = new Set(('ja tai seka etta joka jotka jossa josta jolla johon jonka jota on ovat olla oli mina minun minulle mun me meidan meille '
  + 'sina sinun se sen sita ne niita tama taman nama kun kuin jos niin nyt myos voi voin voisin haluan haluaisin haluamme tarvitsen tarvitsemme tarvitaan '
  + 'sovellus sovelluksen sovellusta sovelluksia sovellukset appi tehda tee teen saada saan mita mika miten missa kaikki kaikkien oma oman omat omaan joku jokin jotain '
  + 'the an and or for to of in on at with my our me we you your it its this that which who want need would like app apps application is are be can could make made do get have has from by as all any some '
  + 'el la los las un una unos unas y o u para por de del al en con mi mis tu tus su sus nuestro nuestra que cual quiero quisiera necesito necesitamos aplicacion aplicaciones es son ser hacer tener todo toda todos algo como').split(' '));

/** Words in a name, a tag or a category that mark an app as a trial. */
const TRIAL = new Set(['test', 'tests', 'testi', 'testing', 'demo', 'demos', 'trial', 'kokeilu','prueba', 'example', 'esimerkki', 'ejemplo', 'template', 'hello', 'smoke', 'sandbox', 'placeholder', 'lorem']);
/** An app opened this often is in use, whatever its tags say. */
const IN_USE = 300;

/** Lower case without diacritics, so "pöytäkirja" and "poytakirja" are one word. */
export function fold(text) {
  return String(text ?? '').toLowerCase().normalize('NFD').replace(/\p{M}+/gu, '');
}

/** The words of a text, folded. */
export function wordsOf(text) {
  return fold(text).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
}

/** The endings taken off, longest first, written as they are after doubled letters became one. */
const ENDINGS = ['iden', 'iten', 'iksi', 'ihin', 'ista', 'ilta', 'isin', 'ien', 'jen', 'ten', 'isa', 'ila', 'ile', 'ing', 'sta', 'lta', 'ksi', 'hin',
  'sa', 'la', 'le', 'ia', 'ja', 'ta', 'n', 't'];
/** The shortest stem an ending may leave. */
const MIN_STEM = 4;

/** A folded word with `nt` as `n` and every doubled letter once. */
const squeeze = (word) => fold(word).replace(/nt(?!t)/g, 'n').replace(/(\p{L})\1+/gu, '$1');

/** A word as a rough stem for comparing (see the file's description). */
export function stemOf(word) {
  let w = squeeze(word);
  if (w.endsWith('nen') && w.length - 2 >= MIN_STEM) return w.slice(0, -3);
  const end = ENDINGS.find((e) => w.endsWith(e) && w.length - e.length >= MIN_STEM);
  if (end) w = w.slice(0, -end.length);
  w = w.replace(/ks[ei]?$/, 's');
  return w.endsWith('s') && w.length > MIN_STEM ? w.slice(0, -1) : w;
}

/** The last vowels an inflection swaps: peli and pelejä, kirja and kirjoja, tehtävä and tehtäviä. */
const SWAPS = new Set(['ei', 'ie', 'ao', 'oa', 'ai', 'ia']);

/**
 * How well a written word fits a word of an app, 0 for not at all. Both are { word, stem }.
 * @param {{ word: string, stem: string }} q what the person wrote
 * @param {{ word: string, stem: string }} a a word of the app
 */
export function matchWord(q, a) {
  if (q.word === a.word) return 3;
  const s = q.stem;
  const t = a.stem;
  // A short word (CRM, ALV, 3D) is an abbreviation: it matches as it is, or begins a longer word.
  if (s.length < MIN_STEM || t.length < MIN_STEM) return q.word.length === 3 && a.word.startsWith(q.word) && /^\p{L}+$/u.test(q.word) ? 1 : 0;
  if (s === t) return 2.8;
  // One begins the other. A short word with two more letters is another word (asiat, asiakas), though a
  // word the person has begun to write still brings the longer ones.
  const near = Math.abs(s.length - t.length) <= (Math.min(s.length, t.length) > MIN_STEM ? 2 : 1);
  if (t.startsWith(s)) return near ? 2.4 : 1.8;
  if (s.startsWith(t)) return near ? 2.4 : t.length > MIN_STEM ? 0.8 : 0;
  if (s.length === t.length && s.slice(0, -1) === t.slice(0, -1) && SWAPS.has(s.slice(-1) + t.slice(-1))) return 2.2;
  let same = 0;
  while (same < s.length && same < t.length && s[same] === t[same]) same++;
  if (same >= 6 && s.length - same <= 2 && t.length - same <= 2) return 1.6;
  if (t.endsWith(s)) return 1.4;
  return s.length > MIN_STEM && t.includes(s) ? 1 : 0;
}

const withStem = (word) => ({ word, stem: stemOf(word) });

/** Stem → the rows of CONCEPTS it stands in, by number. */
const CONCEPT_OF = new Map();
const CONCEPT_WORDS = CONCEPTS.map(([, words], i) => wordsOf(words).map((word) => {
  const w = withStem(word);
  CONCEPT_OF.set(w.stem, [...(CONCEPT_OF.get(w.stem) || []), i]);
  return w;
}));
/** The rows of CONCEPTS a word of an app stands in. */
export const conceptsOf = (stem) => CONCEPT_OF.get(stem) || [];
/**
 * The rows a written word means. Compared as loosely as the search compares, since it is one word; a
 * Finnish compound means both of its parts (varauskalenteri: a booking, a calendar).
 */
const conceptsMeant = (q) => CONCEPT_WORDS.flatMap((words, i) => (words.some((w) => matchWord(q, w) >= 2.2
  || (w.stem.length > MIN_STEM && [q.stem, squeeze(q.word)].some((s) => s.startsWith(w.stem) || s.endsWith(w.stem)))) ? [i] : []));
/** What a word in another language is worth beside the written one. */
const SAME_THING = 1.6;

const man = (app) => app?.manifest || {};
const tagsOf = (app) => (Array.isArray(man(app).tags) ? man(app).tags : []);

/** The words a person wrote that say something about the need; when none does, every word. */
function asked(sentence) {
  const all = [...new Set(wordsOf(sentence))];
  const telling = all.filter((w) => !STOP.has(w));
  return (telling.length ? telling : all).map((word) => { const q = withStem(word); return { ...q, means: conceptsMeant(q) }; });
}

/** The searchable words of an app by where they stand, with the weight of the place. */
function fieldsOf(app) {
  const m = man(app);
  const texts = [m.description, ...Object.values(m.descriptions && typeof m.descriptions === 'object' ? m.descriptions : {})];
  const field = (weight, text) => {
    const words = [...new Set(wordsOf(text))].map(withStem);
    return { weight, words, means: new Set(words.flatMap((w) => conceptsOf(w.stem))) };
  };
  return [
    field(3, m.name),
    field(2, tagsOf(app).join(' ')),
    field(1.5, String(app?.filename || '').replace(/\.html?$/i, '')),
    field(1, texts.filter((text) => typeof text === 'string').join(' ')),
  ];
}

/** How well a written word fits a field: its best word, or the same thing said in another word (both
 *  parts of a compound are worth more than one). */
function fit(q, field) {
  const same = q.means.filter((i) => field.means.has(i)).length;
  let best = same ? SAME_THING + (same - 1) / 2 : 0;
  for (const a of field.words) best = Math.max(best, matchWord(q, a));
  return best * field.weight;
}

/** The fields of a row, worked out once: a search runs on every key press over the whole catalogue. */
const fieldCache = new WeakMap();
function cachedFields(app) {
  let f = fieldCache.get(app);
  if (!f) { f = fieldsOf(app); fieldCache.set(app, f); }
  return f;
}

/** Whether the app has a description in any language. */
const hasDescription = (app) => {
  const m = man(app);
  return !!String(m.description || '').trim() || Object.values(m.descriptions || {}).some((d) => typeof d === 'string' && d.trim());
};

/**
 * Whether an app looks like a trial, by the signs in its row (see the file's description). A trial word
 * the person wrote themselves is no sign: "test cases" finds a test case app in its own place.
 * @param {any} app a listing row
 * @param {string[]} [written] the folded words the person wrote
 */
export function looksLikeTrial(app, written = []) {
  if ((app?.downloads || 0) >= IN_USE) return false;
  const m = man(app);
  const says = (text) => wordsOf(text).some((w) => TRIAL.has(w) && !written.includes(w));
  let signs = 0;
  if (says(m.category)) signs += 2;
  if (tagsOf(app).some((tag) => says(tag))) signs += 2;
  if (says(m.name) || says(app?.filename)) signs += 2;
  if (!hasDescription(app)) signs += 2;
  if (app?.has_screenshot === false) signs += 1;
  if (typeof app?.downloads === 'number' && app.downloads < 3) signs += 1;
  return signs >= 2;
}

/** How much an app is used: opens on a falling scale, copies, and use by a team. */
export function usageScore(app) {
  const teams = app?.team_use && app.team_use.state !== 'none' ? 2 : 0;
  return Math.log2(1 + (app?.downloads || 0)) + Math.log2(1 + (app?.forks || 0)) + teams;
}

const nameOf = (app) => String(man(app).name || app?.filename || '');
const byUse = (a, b) => usageScore(b) - usageScore(a) || nameOf(a).localeCompare(nameOf(b));

/** The apps to look through when nothing is written: the trials last, the most used first. */
export function browseOrder(apps) {
  const rows = [...(apps || [])].sort(byUse);
  const trial = new Set(rows.filter((app) => looksLikeTrial(app)));
  return [...rows.filter((app) => !trial.has(app)), ...rows.filter((app) => trial.has(app))];
}

/** A word found in the app's name in some form of itself. */
const IN_NAME = 3 * 2.2;
/** The words that say how, not what: seuranta, tracking (the rows of app-words.js marked `how`). */
const saysHow = (q) => q.means.length > 0 && q.means.every((i) => CONCEPTS[i][0] === 'how');

/**
 * Every app that matches at least one written word, best first: by how many of the words that say what
 * is needed it matches (`what`), then by where they matched. A word that says how adds only to the
 * latter, so "asiakkaiden seuranta" is first of all about customers. `best` is the strongest match.
 */
function matches(sentence, apps) {
  const query = asked(sentence);
  const what = query.filter((q) => !saysHow(q));
  const written = query.map((q) => q.word);
  const hits = [];
  for (const app of apps || []) {
    const fields = cachedFields(app);
    const found = query.map((q) => Math.max(...fields.map((f) => fit(q, f))));
    const score = found.reduce((sum, v, i) => sum + (saysHow(query[i]) ? v / 2 : v), 0);
    if (!score) continue;
    // Somebody who writes a trial app's own name gets it in its place.
    const trial = looksLikeTrial(app, written) && !found.every((v) => v >= IN_NAME);
    hits.push({ app, score, trial, best: Math.max(...found), what: found.filter((v, i) => v && what.includes(query[i])).length });
  }
  hits.sort((a, b) => Number(a.trial) - Number(b.trial) || b.what - a.what || b.score - a.score || byUse(a.app, b.app));
  return { hits, what: what.length };
}

/**
 * The apps that fit what the person wrote, best first. Several words may stand in any order. An app
 * that matches less than half of what the best one matches is left out, so a sentence does not bring
 * every app that shares one common word with it. An empty sentence gives browseOrder.
 * @param {string} sentence
 * @param {any[]} apps listing rows of GET /v1/apps
 * @returns {any[]}
 */
export function searchApps(sentence, apps) {
  if (!wordsOf(sentence).length) return browseOrder(apps);
  const { hits } = matches(sentence, apps);
  const most = hits.reduce((n, hit) => Math.max(n, hit.what), 0);
  return hits.filter((hit) => hit.what * 2 >= most).map((hit) => hit.app);
}

/**
 * The ready apps to offer before a new one is built: stricter than the search, because nobody asked for
 * a list. No trials, and of the words that say what is needed an app must match every one when there are
 * one or two, and half of them (at least two) when there are more; one match must be in the name, in a
 * tag or as good.
 * @param {string} sentence what the person says they need
 * @param {any[]} apps listing rows of GET /v1/apps
 * @param {number} [limit]
 * @returns {any[]} the rows, best first; empty when nothing fits
 */
export function readyAppsFor(sentence, apps, limit = 3) {
  const { hits, what } = matches(sentence, apps);
  if (!what) return [];
  const least = what <= 2 ? what : Math.max(2, Math.ceil(what / 2));
  return hits.filter((hit) => !looksLikeTrial(hit.app) && hit.what >= least && hit.best >= 2 * SAME_THING).slice(0, limit).map((hit) => hit.app);
}
