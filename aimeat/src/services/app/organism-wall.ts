/**
 * @file src/services/app/organism-wall.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An organism's own app wall: the apps its members opened to the organism, for its
 *   members, with what each is made of and how much it is used. GET /v1/organisms/:id/apps and the
 *   MCP tool aimeat_organism_apps answer with it.
 *
 *   WHY (Jouni, 2026-11-16). In a Claude + AIMEAT training everyone builds an app in an hour, and an
 *   app opened only to the company's organism showed in no list: the public announcement and the
 *   front page wall take public apps only, and the App Catalog's community list is the whole node.
 *   "Jonkinlainen ilmoitustaulu puuttuu jota voisi katsella ja fiilistellä eri kulmista." The wall
 *   shows opens and activity, never stars or a popularity order: no ranking of people
 *   (wish-organisaation-oma-appisein-kollegoiden-apit-n-kyviin-eri-kul). A training is an organism
 *   of its own with an invitation link, so "today's training" is this wall of that organism, in the
 *   order the apps were finished (decision-uusi-sis-ntulo-kysymykset-profiilista-ja-koulutus-omana-orga).
 *
 *   WHAT A MEMBER SEES. Every app whose access is `organism:<id>`, latest version, from any owner,
 *   except one its owner made unlisted or the operator hid (the signed-in listing rules,
 *   AppListOptions.viewerGhii with includeCommunity). Per app: the opens since it was published
 *   (the same count the App Catalog shows everyone), the opens today as one number (a day's
 *   rollup, summed over every viewer, so no person who opened it is named), the author's teams that
 *   the reader shares (this organism, or one the reader is an active member of),
 *   and the capabilities it is made of: the served libraries and cortexes its source loads and its
 *   extensions (services/dependency-map.ts), by their titles in the reader's language.
 *
 *   THE ORGANISM'S OWN APPS FIRST. An app bound to the organism (services/app/organism-binding/) is
 *   listed first with `own` and its custody, whoever may open it, unless the operator took it down;
 *   the apps members opened to the organism follow.
 * @structure WALL_LIMIT · WallApp · OrganismWall · organismWall(deps, who, organismId, lang, reader)
 * @usage const out = await organismWall({ storage, config }, { sub, owner }, orgId, 'fi', caller);
 * @version-history
 *   2026-12-28 — An AI reader gets the content risk marks of other accounts' apps, and the use is read for the
 *     apps of the wall only (security review portion 88, F-3, F-4).
 *   2026-12-28 — An app opened to the organism stays on its wall when its author's account closes (security
 *     review portion 85, C-4).
 *   2026-12-26 — An app only its owner opens is on the wall for its owner alone.
 *   v1.2.0 — 2026-12-24 — `state` and `teams_using`: whether teams use the app (services/team-record/tools-store.ts).
 *   v1.1.1 — 2026-12-17 — An author's teams are named only in this organism and the organisms the
 *     reader is an active member of (security review portion 24, F-018c85ad76).
 *   v1.1.0 — 2026-12-08 — The organism's own apps first, marked `own` with their custody (app space phase 4).
 *   v1.0.0 — 2026-11-20 — Initial (wish-organisaation-oma-appisein-kollegoiden-apit-n-kyviin-eri-kul).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { organismMemberGate } from '../organism-read/member.js';
import { dependencyIndex } from '../dependency-map.js';
import { getLibraryPackIndex } from '../../data/library-packs.js';
import { queryUsageRollupLive } from '../usage/usage-read.js';
import { listTeamsOf } from '../team/status.js';
import { teamDisplayName } from '../team-record/record.js';
import { appUseOf, stateOf, useKey, type ToolState } from '../team-record/tools-store.js';
import { appIsOwnerOnly } from '../app-access/access.js';
import { keptByOrganism } from '../app-record/access-facts.js';
import { resolveAppUrls } from '../app-address/urls.js';
import { appRowsForReader, type RiskFields } from '../content/app-words-risk.js';
import type { RiskReader } from '../content/risk-read.js';
import { logger } from '../../utils/logger.js';
import { toLocale } from '../../i18n.js';

/** The most apps one wall lists: a training of a hundred people, with room. */
export const WALL_LIMIT = 300;
/** The most authors whose teams are read for one wall. */
const TEAM_AUTHORS = 200;

export interface WallCapability { id: string; title: string; kind: 'library' | 'cortex' | 'extension' }

export interface WallApp {
  owner: string;
  filename: string;
  name: string;
  description: string;
  icon: string | null;
  url: string | null;
  /** When the latest version was published. */
  published_at: string;
  /** Opens since the app was first published (the App Catalog's count). */
  opens: number;
  /** Opens today (UTC day), summed over every viewer. */
  opens_today: number;
  /** The author's teams, in the reader's language. */
  teams: string[];
  capabilities: WallCapability[];
  /** none: no team uses it · team: at least one does · everyone: a unit took it into use for all its teams. */
  state: ToolState;
  /** How many teams use it. */
  teams_using: number;
  /** True for an app that belongs to the organism (app space phase 3b); listed first. */
  own?: boolean;
  /** With `own`: whether it waits for a responsible person (custody 'organism'). */
  custody?: string | null;
  /** For an AI reader: the marks of what another account wrote about the app (content/app-words-risk.ts). */
  content_risk?: RiskFields['content_risk'];
}

export interface OrganismWall { organism: { id: string; name: string }; apps: WallApp[]; day: string; content_risk_warning?: string }

export type WallResult =
  | { ok: true; wall: OrganismWall }
  | { ok: false; status: 403 | 404; code: 'ACCESS_DENIED' | 'NOT_FOUND'; message: string };

/**
 * The wall of `organismId` for `who`: `sub` is the resolved principal (resolveIdentity, so an agent
 * attached to the organism reads it too) and `owner` the owner's account name. Refused for a non-member.
 * `reader` decides whether the apps carry content risk marks: null and the owner in person get none.
 */
export async function organismWall(
  deps: { storage: Storage; config: AimeatConfig },
  who: { sub?: string; owner?: string },
  organismId: string,
  langAsked: string,
  reader: RiskReader | null = null,
): Promise<WallResult> {
  const { storage, config } = deps;
  const lang = toLocale(langAsked);
  const gate = await organismMemberGate(storage, organismId, who);
  if (!gate.ok) {
    return gate.code === 'NOT_FOUND'
      ? { ok: false, status: 404, code: 'NOT_FOUND', message: 'There is no such organism.' }
      : { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'The app list of an organism is for its members.' };
  }
  const viewerGhii = who.owner ? (who.owner.includes('@') ? who.owner : `${who.owner}@${config.nodeId}`) : undefined;
  const { apps: opened } = await storage.listApps({
    // The reader is a member (the gate above), so the apps of a closed account that the organism keeps are here.
    access: `organism:${organismId}`, viewerGhii, includeCommunity: true, keptForMembers: true, limit: WALL_LIMIT,
  });
  // The organism's own apps come first, whoever may open them; an operator's takedown leaves them out.
  const bound = await storage.listAppsOfOrganism(organismId, { limit: 200 });
  const boundByKey = new Map(bound.map(b => [`${b.ownerGhii} ${b.filename}`, b]));
  const own = [];
  for (const b of bound) {
    const listed = opened.find(a => a.ownerGaii === b.ownerGhii && a.filename === b.filename);
    const rec = listed ?? await storage.getApp(b.ownerGhii, b.filename);
    // An app only its owner opens is on nobody else's list, the organism it belongs to included.
    // One that a closed account hides is here only when it is opened to this organism, so `opened` lists it.
    if (rec && (!rec.operatorHidden || (keptByOrganism(rec) && rec.access === `organism:${organismId}`)) && (!appIsOwnerOnly(rec) || rec.ownerGaii === viewerGhii)) own.push(rec);
  }
  const apps = [...own, ...opened.filter(a => !boundByKey.has(`${a.ownerGaii} ${a.filename}`))];
  const day = new Date().toISOString().slice(0, 10);
  if (apps.length === 0) return { ok: true, wall: { organism: { id: organismId, name: gate.organism.name }, apps: [], day } };

  const refs = apps.map(a => ({ ownerGaii: a.ownerGaii, filename: a.filename }));
  const [downloads, index, urls, today, use] = await Promise.all([
    storage.getAppDownloadsForApps(refs),
    dependencyIndex(storage),
    resolveAppUrls(config, storage, apps.map(a => ({ owner: a.ownerName, filename: a.filename }))),
    opensToday(storage, day, new Set(apps.map(a => `${a.ownerName}/${a.filename}`))),
    appUseOf(storage, apps.map(a => ({ ownerGhii: a.ownerGaii, filename: a.filename }))),
  ]);

  const titles = new Map(getLibraryPackIndex(lang).map(p => [p.id, p.title]));
  // The teams an author is in are named only where the reader is in the same organism.
  const shared = new Set<string>([organismId]);
  if (who.owner) {
    for (const m of await storage.listMembershipsByGhii(who.owner)) if (m.status === 'active') shared.add(m.organismId);
  }
  const teamsOf = await authorTeams(storage, [...new Set(apps.map(a => a.ownerName))].slice(0, TEAM_AUTHORS), lang, shared);

  const listed: WallApp[] = apps.map(a => {
    const ref = `${a.ownerName}/${a.filename}`;
    const req = index.byApp.get(ref);
    const capabilities: WallCapability[] = [
      ...(req?.packs ?? []).map(p => ({ id: p.name, title: titles.get(p.name) ?? p.name, kind: 'library' as const })),
      ...(req?.cortex ?? []).map(c => ({ id: c.name, title: titles.get(c.name) ?? c.name, kind: 'cortex' as const })),
      ...(req?.extensions ?? []).map(e => ({ id: e.name, title: e.name, kind: 'extension' as const })),
    ];
    const used = use.get(useKey(a.ownerGaii, a.filename));
    const manifest = a.manifest as { name?: string; description?: string; icon?: string };
    return {
      owner: a.ownerName,
      filename: a.filename,
      name: manifest.name || a.filename,
      description: manifest.description || '',
      icon: typeof manifest.icon === 'string' ? manifest.icon : null,
      url: urls[ref] ?? null,
      published_at: a.createdAt,
      opens: downloads[`${a.ownerGaii} ${a.filename}`] ?? 0,
      opens_today: today.get(ref) ?? 0,
      teams: teamsOf.get(a.ownerName) ?? [],
      capabilities,
      state: stateOf(used),
      teams_using: used?.teams.length ?? 0,
      ...(boundByKey.has(`${a.ownerGaii} ${a.filename}`) ? { own: true, custody: boundByKey.get(`${a.ownerGaii} ${a.filename}`)!.custody ?? null } : {}),
    };
  });
  const marked = await appRowsForReader(deps, reader, listed, a => ({ owner: a.owner, filename: a.filename, words: [a.name, a.description] }));
  return { ok: true, wall: { ...marked.warning, organism: { id: organismId, name: gate.organism.name }, apps: marked.rows, day } };
}

/**
 * Opens today per app, from the day rollup of opens by viewer (cut `call.app.visitor`), summed over
 * every viewer and kept only for the apps on this wall. Only the sum leaves this function, so no
 * person who opened an app is named. A failed read answers no counts rather than failing the wall.
 */
async function opensToday(storage: Storage, day: string, apps: Set<string>): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  try {
    const rows = await queryUsageRollupLive(storage, { cut: 'call.app.visitor', grain: 'day', from: day, to: day, limit: 20_000 }, 'call');
    for (const r of rows) {
      if (r.surface !== 'app' || !apps.has(r.appId)) continue;
      out.set(r.appId, (out.get(r.appId) ?? 0) + (r.calls ?? 0));
    }
  } catch (err) {
    logger.warn('[organism-wall] the opens of today could not be read; the list shows none', { error: String(err) });
  }
  return out;
}

/**
 * Each author's teams (organisms with a team record they are an active member of), by name in `lang`,
 * among the organisms `shared` holds: this wall's organism and the ones the reader is an active member
 * of. Every team of the author was listed, so a member of one organism learned the private teams a
 * colleague is in elsewhere on the node (security review portion 24, F-018c85ad76).
 */
async function authorTeams(storage: Storage, authors: string[], lang: string, shared: Set<string>): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  await Promise.all(authors.map(async (author) => {
    try {
      const teams = (await listTeamsOf(storage, author)).filter(t => shared.has(t.organism.id));
      out.set(author, teams.map(t => teamDisplayName(t.team, lang, t.organism.name)));
    } catch (err) {
      logger.warn('[organism-wall] an author\'s teams could not be read', { author, error: String(err) });
    }
  }));
  return out;
}
