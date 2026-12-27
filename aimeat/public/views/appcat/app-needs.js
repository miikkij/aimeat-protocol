/**
 * @file public/views/appcat/app-needs.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The needs the Apps page groups the ready apps by: sales and customers, money and invoices,
 *   work and projects, teams and decisions, own use, games. Nothing of this is stored: an app's groups
 *   are worked out here from the category and the tags its manifest already has, and from the words of
 *   its name and descriptions (app-words.js says which group a word belongs to). The published
 *   categories say little by themselves (most apps are `tool` or `utility`), so the tags and words carry
 *   most of the answer. An app may stand in several groups; a game stands among the games only; an app
 *   no sign fits is found under All.
 *
 *   A tag or a word of the name decides alone. A description decides only when it speaks of two different
 *   things of one group, because one word in a long text is often about something else.
 *
 *   audienceOf(app) is the one line on a card that says who the app is for. It is drawn only from what
 *   the app declares (who may open it, its category, its tags), never from the words of its description.
 * @structure NEEDS · needsOf(app) · inNeed(app, need) · audienceOf(app)
 * @usage import { NEEDS, inNeed } from './app-needs.js'; rows.filter((sa) => inNeed(sa, 'money'))
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial: the category buttons of the new Apps view (Jouni, 2026-12-26).
 */
import { conceptsOf, stemOf, wordsOf } from './app-search.js';
import { CONCEPTS } from './app-words.js';

/** The groups in the order of the buttons; `all` is every app. */
export const NEEDS = ['sales', 'money', 'work', 'team', 'own', 'games', 'all'];

/** The categories that say the group by themselves. `tool`, `utility` and `business` say none. */
const CATEGORY = {
  marketing: 'sales', sales: 'sales', crm: 'sales',
  finance: 'money', accounting: 'money',
  productivity: 'work', project: 'work',
  team: 'team',
  family: 'own', education: 'own', creative: 'own', music: 'own', sports: 'own', health: 'own', lifestyle: 'own', personal: 'own',
  game: 'games', games: 'games', toy: 'games',
};

const man = (app) => app?.manifest || {};
const tagsOf = (app) => (Array.isArray(man(app).tags) ? man(app).tags.map((tag) => String(tag).toLowerCase().trim()) : []);
const categoryOf = (app) => String(man(app).category || '').toLowerCase().trim();

/** The groups a text speaks of: group → how many different things of it. */
function counted(text) {
  const things = new Set(wordsOf(text).map(stemOf).flatMap(conceptsOf));
  /** @type {Record<string, number>} */
  const by = {};
  for (const i of things) { const need = CONCEPTS[i][0]; if (NEEDS.includes(need)) by[need] = (by[need] || 0) + 1; }
  return by;
}

/** A tag that is a word for a game and nothing else: `game`, `board-game`, not `game-design`. */
const isGameTag = (tag) => {
  const words = wordsOf(tag);
  const last = words[words.length - 1];
  return !!last && conceptsOf(stemOf(last)).some((i) => CONCEPTS[i][0] === 'games');
};

/** @type {WeakMap<object, Set<string>>} one answer per row: the buttons ask it for the whole catalogue */
const known = new WeakMap();

/** The groups an app stands in, from its category, tags, name and descriptions. Empty: only under All. */
export function needsOf(app) {
  if (!app || typeof app !== 'object') return new Set();
  const cached = known.get(app);
  if (cached) return cached;
  const m = man(app);
  const byCategory = CATEGORY[categoryOf(app)];
  const tags = counted(tagsOf(app).join(' '));
  let out;
  // A game is a game whatever it is about: a trading game is no accounting tool.
  if (byCategory === 'games' || (!byCategory && tagsOf(app).some(isGameTag))) {
    out = new Set(['games']);
  } else {
    const texts = [m.description, ...Object.values(m.descriptions && typeof m.descriptions === 'object' ? m.descriptions : {})];
    const name = counted(m.name);
    const words = counted(texts.filter((text) => typeof text === 'string').join(' '));
    out = new Set(NEEDS.filter((need) => need !== 'games' && (byCategory === need || tags[need] || name[need] || words[need] >= 2)));
  }
  known.set(app, out);
  return out;
}

/** Whether an app is shown under a button. */
export const inNeed = (app, need) => need === 'all' || needsOf(app).has(need);

const TEAM_TAGS = new Set(['team', 'teams', 'tiimi', 'tiimit', 'equipo', 'organism', 'organisation', 'organization', 'collaboration']);
const FAMILY_TAGS = new Set(['family', 'family-friends', 'perhe', 'familia', 'suku']);

/**
 * Who the app says it is for: 'place' (only the members of one shared place may open it), 'team',
 * 'family', or '' when the app does not say.
 */
export function audienceOf(app) {
  if (typeof app?.open_to === 'string' && app.open_to.startsWith('organism')) return 'place';
  const tags = tagsOf(app);
  if (tags.some((tag) => TEAM_TAGS.has(tag))) return 'team';
  return categoryOf(app) === 'family' || tags.some((tag) => FAMILY_TAGS.has(tag)) ? 'family' : '';
}
