/**
 * @file src/services/data-map/data-map-from-model.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data map of an app that declares its data model (services/app-model/data-model.ts), so the
 *   map exists from the first publish and follows the model.
 *
 *   NOTHING IS GUESSED. What the app is, what it is for, and why each kind is stored where it is are
 *   sentences the builder wrote in the model; the closed columns follow from the kind's `store`. What
 *   the model cannot say stays `unstated`, which the map's own check names.
 *
 *   A MAP SOMEBODY WROTE IS NEVER REPLACED. A map made here is marked `fromModel`; the marker goes when
 *   aimeat_datamap_set writes the map, and from then on a publish leaves it alone.
 * @structure mapFromModel(model, at, { invites, visits, handsOut }) · modelAppInvites(html, model, scopes) · modelAppVisits(html, model) ·
 *   modelAppHandsOut(html, model) · followsModel(map)
 * @usage if (followsModel(existing)) await writeAppDataMap(deps, caller, appId, mapFromModel(model, at));
 * @version-history
 *   v1.6.1 — 2026-12-29 — The search for a switch behind a comment reads each character once (security review portion 90, E-2).
 *   v1.6.0 — 2026-12-28 — An Atelier 2 app that tells what happened while the person was away keeps the time of their
 *     last visit, and the map has a row for it. The text its page "Start an AI" gives to an AI without a connection
 *     holds records, and the map says so in what leaves.
 *   v1.5.0 — 2026-12-28 — What the app sends elsewhere is in the map when the model says it (`leaves`), an empty list too.
 *   v1.4.0 — 2026-12-28 — An app drawn with modelApp() that may invite says so in the map: its people page invites.
 *   v1.3.0 — 2026-12-26 — A kind with a memory key of its own, a kind in a place beside the main workspace, and the
 *     fields inside a field.
 *   v1.2.0 — 2026-12-25 — A kind kept in a row table, and a kind whose space has another name.
 *   v1.1.0 — 2026-12-25 — The writers column follows the kind's own `writers`.
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import type { AppModel, ModelField, ModelKind, ModelStore, ModelText, ModelWriter } from '../app-model/data-model.js';
import { isAtelier2 } from '../app-record/atelier-version.js';
import { DATA_MAP_SPEC, type DataMap, type DataMapForm, type DataMapRow, type LeavesRow } from '../data-map-record/data-map-types.js';

const wordsOf = (t: ModelText): string => (typeof t === 'string' ? t : t.en ?? Object.values(t)[0] ?? '');

/** The columns that follow from where a kind is stored (sdk-libs/data/model-stores.js writes it so). */
const BY_STORE: Record<ModelStore, Pick<DataMapRow, 'where' | 'owner' | 'readers' | 'writers' | 'shape'>> = {
  mine: { where: 'owner-memory-private', owner: 'person', readers: 'owner-only', writers: ['person-in-the-ui'], shape: 'collection-under-one-key' },
  public: { where: 'owner-memory-public', owner: 'person', readers: 'anyone', writers: ['person-in-the-ui'], shape: 'collection-under-one-key' },
  team: { where: 'organism-workspace', owner: 'organism', readers: 'organism-members', writers: ['person-in-the-ui'], shape: 'one-per-thing' },
  app: { where: 'extension-namespace', owner: 'extension', readers: 'the-app-itself', writers: ['an-extension-server-side'], shape: 'one-record' },
};

/** The writer of the model in the map's words. */
const WRITER: Record<ModelWriter, DataMapRow['writers'][number]> = { person: 'person-in-the-ui', ai: 'the-app-for-the-person', agent: 'an-agent' };

/** Who writes a kind: what its store says, or the writers it names, and the app's server code where that stores it. */
function writersOf(kind: ModelKind): DataMapRow['writers'] {
  if (!kind.writers) return BY_STORE[kind.store].writers;
  const named = kind.writers.map((w) => WRITER[w]);
  return kind.store === 'app' ? [...BY_STORE.app.writers, ...named] : named;
}

/** The fields by their names, those inside a field in brackets after it: "Cash (Day, Amount)". */
const fieldsText = (fields: Record<string, ModelField>): string => Object.values(fields).map((f) => wordsOf(f.label) + (f.fields ? ` (${fieldsText(f.fields)})` : '')).join(', ');

function rowOf(model: AppModel, name: string, kind: ModelKind): DataMapRow {
  const place = kind.place ? model.places?.[kind.place] : undefined;
  return {
    what: kind.store === 'team' ? kind.space ?? name : kind.key ?? `${model.app}.${name}`,
    holds: `${wordsOf(kind.label)}: ${fieldsText(kind.fields)}`,
    kind: 'register',
    usedFor: 'app-cannot-run-without',
    ...BY_STORE[kind.store],
    ...(kind.rows ? { where: 'organism-rows' as const } : {}),
    ...(kind.key?.includes('<id>') ? { shape: 'one-per-thing' as const } : kind.key ? { shape: 'one-record' as const } : {}),
    writers: writersOf(kind),
    keptFor: 'until-deleted',
    lossRisk: 'only-copy',
    personalData: kind.personal === undefined ? 'unstated' : kind.personal ? 'yes' : 'no',
    ...(kind.domains ? { domains: kind.domains } : {}),
    why: place ? `${wordsOf(kind.why).replace(/([^.!?])$/, '$1.')} Kept in ${place.many ? 'every workspace' : 'the workspace'} "${wordsOf(place.label)}".` : wordsOf(kind.why),
  };
}

/** Who the app is for, as far as its stores say it; what only code decides stays unstated. */
function formOf(model: AppModel): DataMapForm {
  if (model.form) return model.form;
  const stores = new Set(Object.values(model.kinds).map((k) => k.store));
  if (stores.has('app')) return 'unstated';
  if (stores.has('team')) return 'organism-workspace';
  return stores.has('public') ? 'public-service' : 'private';
}

/**
 * Whether the page's own people page invites into the group: modelApp() draws one when the app asks for the word
 * and keeps a kind in a workspace. A page that calls the invitations itself says so in a map somebody writes.
 */
export function modelAppInvites(html: string, model: AppModel, scopes: readonly string[]): boolean {
  return /\.modelApp\s{0,8}\(/.test(html) && Object.values(model.kinds).some((k) => k.store === 'team')
    && scopes.some((s) => s === 'organism:invite' || s === 'organism:*');
}

/**
 * Whether the page says it in its code. What only a comment says counts as not said, so that a row is rather too
 * many than missing: a match behind `//` or `/*` on its line, or on a line that begins with `*`, where a line also
 * begins behind a `>`. The page is read once from match to match, so a long line of matches costs its length.
 */
function saysIt(html: string, words: RegExp): boolean {
  let read = 0;
  let lineStart = 0;
  let comment = false;
  let blank = true;
  for (const m of html.matchAll(words)) {
    for (; read < m.index; read++) {
      const ch = html[read]!;
      if (ch === '\n' || ch === '>') { lineStart = read + 1; comment = false; blank = true; continue; }
      if (comment) continue;
      if (ch === '*' && blank) comment = true;
      else if ((ch === '/' || ch === '*') && read > lineStart && html[read - 1] === '/') comment = true;
      if (blank && /\S/.test(ch)) blank = false;
    }
    if (!comment) return true;
  }
  return false;
}

const WITHOUT_ACTIVITY = /\boverview\s{0,8}:\s{0,8}\{[^{}]{0,400}\bactivity\s{0,8}:\s{0,8}false\b/g;
const WITHOUT_AI = /\bai\s{0,8}:\s{0,8}false\b/g;
const CALLS_MODEL_APP = /\.modelApp\s{0,8}\(/;

/**
 * Whether the page keeps the time of the person's last visit: the overview of an Atelier 2 app says what has
 * happened since then (sdk-libs/atelier-2/activity.js), unless the app leaves that part out.
 */
export function modelAppVisits(html: string, model: AppModel): boolean {
  if (!isAtelier2(html)) return false;
  if (/\.activity\s{0,8}\(/.test(html)) return true;
  return CALLS_MODEL_APP.test(html) && !saysIt(html, WITHOUT_ACTIVITY)
    && Object.values(model.kinds).some((k) => k.writers?.length);
}

/**
 * Whether the page gives a person the text of a record for an AI that has no connection (sdk-libs/atelier-2/
 * ai-start.js): it does so for a kind an AI works with, when a step of it makes the record somebody's.
 */
export function modelAppHandsOut(html: string, model: AppModel): boolean {
  return isAtelier2(html) && CALLS_MODEL_APP.test(html) && !saysIt(html, WITHOUT_AI)
    && Object.values(model.kinds).some((k) => k.tools?.length && Object.values(k.fields).some((f) => f.moves?.some((m) => m.by !== 'person' && m.set?.some((n) => k.fields[n]?.type === 'person'))));
}

/** The person copies the text out themselves: the app runs no model, so `to` names none (data-map-record/app-signals.ts reads it as one). */
const HANDED_OUT: LeavesRow = {
  what: 'The text a person copies to an AI without a connection: one record, and the names and texts of the others it needs',
  to: 'The service the person copies it to',
  recallable: false,
};

/** The row of the last visit: the person's own, and nobody else reads it. */
const visitsRow = (app: string): DataMapRow => ({
  what: `${app}.__visits`,
  holds: 'The time of the person\'s last visit in each workspace',
  kind: 'register',
  usedFor: 'app-resumes-where-it-left',
  ...BY_STORE.mine,
  shape: 'one-record',
  writers: ['the-app-for-the-person'],
  keptFor: 'until-deleted',
  lossRisk: 'may-vanish',
  personalData: 'yes',
  domains: [],
  why: 'The app tells the person what has happened since they were last here.',
});

export function mapFromModel(model: AppModel, at: string, more: { invites?: boolean; visits?: boolean; handsOut?: boolean } = {}): DataMap {
  const kinds = Object.entries(model.kinds);
  const byExtension = kinds.some(([, k]) => k.store === 'app' || k.actions);
  return {
    spec: DATA_MAP_SPEC,
    what: model.what,
    usedFor: model.usedFor,
    form: formOf(model),
    arrangement: kinds.map(([, k]) => `${wordsOf(k.label)}: ${wordsOf(k.why)}`).join(' '),
    machinery: [...(byExtension ? ['extensions'] : []), ...(more.invites ? ['invites-people'] : [])],
    leaves: [...(model.leaves ?? []), ...(more.handsOut ? [HANDED_OUT] : [])],
    ...(model.leaves ? { leavesTold: true as const } : {}),
    held: [...kinds.map(([name, k]) => rowOf(model, name, k)), ...(more.visits ? [visitsRow(model.app)] : [])],
    elsewhere: [],
    source: 'declared',
    fromModel: true,
    at,
  };
}

/** Whether a publish may write the map from the model: there is none, or the last one was made so. */
export const followsModel = (map: DataMap | null): boolean => !map || map.source === 'none' || map.fromModel === true;
