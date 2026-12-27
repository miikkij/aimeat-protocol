/**
 * @file src/services/app/person-answer-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who gets the four answers about an app's data (person-answer.ts), and from where: the
 *   read of one app's data map, the consent question, and every app the person has connected.
 *
 *   THE MAP'S OWN READ DECIDES FIRST. answerOfRead() words a map that readProgramMap() has already
 *   answered, so the REST read and aimeat_datamap_get give the answer to whoever gets the map and a 404
 *   to everybody else.
 *
 *   THE PERSON BEING ASKED. A person may be asked about, or hold a grant for, an app the public read
 *   does not show: one behind an access code, or one that is not listed. mapForGrantee() gives them the
 *   answer when they are signed in on this node, the operator has not hidden the app from them and the
 *   app's audience admits them (closedToGrantee, signInGateOf). A request with no account gets the
 *   answer only for an app whose map anyone reads. Everybody else gets null, and an app that does not
 *   exist gives the same null. The person gets the sentences alone, never the map.
 *
 *   A MAP HELD FROM THE READING AI. The sentences quote words the map's maker wrote, so an AI that reads
 *   another account's map gets them under the content risk rules the map itself is read by
 *   (compliance/map-risk.ts): a held map gives no answer and the field that says so, a marked one the
 *   warning. A person in the browser is not asked.
 * @structure answerOfRead() · answerAtConsent() · answersOfConnectedApps() · mapForGrantee()
 * @usage const { apps } = await answersOfConnectedApps(storage, config, { owner, auth }, caller, 'fi');
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import type { Locale } from '../../i18n.js';
import type { AudienceAuth } from '../audience.js';
import { localAccountName } from '../../utils/gaii.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { listActiveAppGrants } from './grant-list.js';
import { isPortfolioTarget } from './grant-portfolio.js';
import { closedToGrantee } from './grant-standing.js';
import { accountAppReader, signInGateOf } from '../app-access/read-gate.js';
import { mayViewApp } from '../app-access/visibility.js';
import { splitAppRef } from '../compliance/data-map-access.js';
import type { ReadMapResult } from '../compliance/map-risk.js';
import { recordsForReader, type RiskReader } from '../content/risk-read.js';
import type { ContentRisk } from '../content-risk/risk-types.js';
import { readMapWithVersion } from '../data-map/data-map-store.js';
import type { DataMap } from '../data-map-record/data-map-types.js';
import { personAnswer, type PersonAnswer } from '../data-map/person-answer.js';

/** The person a consent question is put to, or whose grants are listed: their account and credential. */
export interface AskedPerson {
  owner: string;
  auth: AudienceAuth;
}

/** How many apps are read at the same moment for the list of connected apps. */
const READS_AT_ONCE = 8;

/**
 * The answer beside a map that was just read. Null for an outside app (`eco:<app>`): it holds no app
 * grant, so what ending the permission does is another rule. Null too for a map held from this reader:
 * its `content_risk` says why, and "the maker has not told" would be false.
 */
export function answerOfRead(out: ReadMapResult, locale: Locale): PersonAnswer | null {
  if (!out.about || out.contentRisk?.held) return null;
  return personAnswer({ app: out.app, name: out.about.name, map: out.dataMap, scopes: out.about.scopes, held: false }, locale);
}

/** A map read for a person, with its record when somebody else wrote it: that is what the risk rules are asked about. */
interface GranteeMap { map: DataMap | null; foreign: MemoryRecord | null }

/**
 * The map of `app` for a person who is asked about the app or holds a grant for it. `{ map: null }` is
 * an app without a map; null is an app this person is told nothing about, which is what an app that does
 * not exist gives too.
 */
async function mapForGrantee(
  storage: Storage, config: AimeatConfig, app: string, person: AskedPerson | null,
): Promise<GranteeMap | null> {
  const ref = splitAppRef(app);
  if (!ref) return null;
  const record = await storage.getAppByOwnerName(localAccountName(ref.owner), ref.filename);
  if (!record) return null;
  if (person) {
    if (await closedToGrantee(storage, app, person.owner)) return null;
    if (person.owner !== record.ownerName
      && await signInGateOf(storage, config, record, record, accountAppReader(person.auth, person.owner))) return null;
  } else if (!await mayViewApp(storage, config, null, record, 'data map')) {
    return null;
  }
  const { map, record: stored } = await readMapWithVersion(storage, record.ownerGaii, appDataMapId(ref.filename));
  return { map, foreign: map && person?.owner !== record.ownerName ? stored : null };
}

/**
 * The answer for the app a consent question asks about: the permissions are the ones the request names.
 * `person` is null while nobody is signed in on the consent page. Only a person in the browser is asked
 * a consent question, so the content risk rules have no reader here.
 */
export async function answerAtConsent(
  storage: Storage, config: AimeatConfig, request: { app: string; appName: string; scopes: string[] },
  person: AskedPerson | null, locale: Locale,
): Promise<PersonAnswer | null> {
  if (isPortfolioTarget(request.app)) return null;
  const read = await mapForGrantee(storage, config, request.app, person);
  return read && personAnswer({ app: request.app, name: request.appName, map: read.map, scopes: request.scopes, held: false }, locale);
}

/**
 * One app the person has connected. `answer` is null when the app is gone or closed to them, and for a map
 * held from the AI that reads, which `content_risk` then says.
 */
export interface ConnectedAppAnswer {
  grant_id: string;
  app: string;
  app_name: string;
  app_origin: string;
  granted_at: string;
  last_used_at: string | null;
  answer: PersonAnswer | null;
  content_risk?: ContentRisk;
}

/**
 * The answers for every app the person has given a permission to, with the permission's id. The account
 * comes from the caller's own session, never from the request; `reader` is who reads the answer, the
 * person or an AI of theirs.
 */
export async function answersOfConnectedApps(
  storage: Storage, config: AimeatConfig, person: AskedPerson, reader: RiskReader, locale: Locale,
): Promise<{ apps: ConnectedAppAnswer[]; total: number; content_risk_warning?: string }> {
  const { grants } = await listActiveAppGrants(storage, person.owner);
  const ofApps = grants.filter(g => !isPortfolioTarget(g.app));
  const reads: Array<GranteeMap | null> = [];
  for (let i = 0; i < ofApps.length; i += READS_AT_ONCE) {
    reads.push(...await Promise.all(ofApps.slice(i, i + READS_AT_ONCE).map(g => mapForGrantee(storage, config, g.app, person))));
  }
  const foreign = reads.flatMap(r => (r?.foreign ? [r.foreign] : []));
  const asked = await recordsForReader({ storage, config }, reader, foreign);
  const riskOf = new Map(asked.records.map(r => [r.record, r.risk]));
  const apps = ofApps.map((g, i): ConnectedAppAnswer => {
    const read = reads[i];
    const risk = read?.foreign ? riskOf.get(read.foreign) ?? null : null;
    return {
      grant_id: g.grant_id, app: g.app, app_name: g.app_name, app_origin: g.app_origin,
      granted_at: g.granted_at, last_used_at: g.last_used_at,
      answer: read && !risk?.held ? personAnswer({ app: g.app, name: g.app_name, map: read.map, scopes: g.scopes, held: true }, locale) : null,
      ...(risk ? { content_risk: risk } : {}),
    };
  });
  return { apps, total: apps.length, ...(asked.warning ? { content_risk_warning: asked.warning } : {}) };
}
