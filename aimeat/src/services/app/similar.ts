/**
 * @file src/services/app/similar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The apps that already do something like what a person is about to build, among the apps
 *   that person may open: compared on the name, the tags, the description and the app's public tools, each
 *   with who made it and how many teams use it. It proposes and never refuses: building one's own is
 *   always possible. Asked before a build (services/appdev/overview.ts `needs`) and after the first
 *   publish of an app (services/app/internal/publish-next-steps.ts).
 * @structure SimilarApp · similarApps · similarForReader · SIMILAR_NOTE · similarStep
 * @usage const rows = await similarApps(deps, callerContext, 'track the vacation requests of a team');
 * @version-history
 *   2026-12-28 — The publish answer names the apps that whoever reads it may see: an agent an organism does
 *     not admit and a builder outside it got the apps opened to the organism (security review portion 88,
 *     F-1). The use of the best matches alone is read (F-3).
 *   2026-12-27 — Another account's name and description carry the content risk marks for an AI (similarForReader).
 *   2026-12-26 — The tools are read as the asking person: an app that opens for some tells its tools to them.
 *   v1.0.0 — 2026-12-24 — Initial (wish-yhden-tekem-st-ty-kalusta-tulee-kaikkien-ty-kalu).
 */
import type { AimeatConfig } from '../../config.js';
import type { AppSummaryRecord, Storage } from '../../storage/interface.js';
import type { AudienceAuth } from '../audience.js';
import { listPublicAppTools } from '../../commerce/app-tool-catalog.js';
import { isCommonWord, purposeQuery, rankByPurpose } from '../text-match/purpose-match.js';
import { appUseOf, stateOf, useKey, type ToolState } from '../team-record/tools-store.js';
import { logger } from '../../utils/logger.js';
import { localAccountName, localAccountOf } from '../../utils/gaii.js';
import { appDisplayName } from '../app-record/app-ref.js';
import { listingAudienceOf } from './catalogue-page.js';
import { resolveAppUrls } from '../app-address/urls.js';
import type { RiskReader } from '../content/risk-read.js';
import { appRowsForReader, type RiskFields } from '../content/app-words-risk.js';

const CANDIDATES = 1000;
const MAX_SIMILAR = 5;
/** Of the words that tell something, the share a candidate meets before it is called similar. */
const SHARE = 0.3;

/** Words nearly every request to build an app has, so they tell no app apart. */
const BUILD_WORDS = new Set([
  'app', 'apps', 'application', 'tool', 'tools', 'page', 'simple', 'make', 'build', 'create', 'new', 'use', 'used', 'using', 'show', 'shows', 'user', 'users', 'people', 'person',
  'sovellus', 'sovelluksen', 'sovellusta', 'työkalu', 'työkalun', 'työkalua', 'sivu', 'tee', 'tehdä', 'rakenna', 'uusi', 'uuden', 'yksinkertainen', 'jolla', 'jossa', 'näyttää', 'käyttäjä', 'käyttäjän',
  'aplicación', 'herramienta', 'página', 'crear', 'hacer', 'nueva', 'nuevo', 'simple', 'usuario', 'usuarios',
]);

export interface SimilarApp {
  /** `<owner>/<file name>`. */
  app: string;
  name: string;
  description: string;
  url: string | null;
  made_by: string;
  /** The asker's own app. */
  yours: boolean;
  /** none: no team uses it · team: at least one does · everyone: a unit took it into use for all its teams. */
  state: ToolState;
  teams: number;
  /** Whether a copy of it can be taken as the start of another app. */
  forkable: boolean;
}

export const SIMILAR_NOTE = 'Apps this person can open that already do something like this. Tell them about the ones that fit BEFORE you build, by name, with who made each and what it does, and ask: use it as it is, ask its maker for the missing part (aimeat_app_feedback_send), take a copy when forkable is true, or build a new one. The answer is theirs. An empty list means nothing similar was found, not that nothing exists.';

export async function similarApps(
  deps: { storage: Storage; config: AimeatConfig },
  who: { auth: AudienceAuth; ownerGhii: string },
  text: string,
  opts: { except?: string; limit?: number } = {},
): Promise<SimilarApp[]> {
  const { storage, config } = deps;
  const telling = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(w => !BUILD_WORDS.has(w) && !isCommonWord(w)).join(' ');
  const query = purposeQuery(telling);
  if (!query) return [];
  const audience = await listingAudienceOf(storage, who.auth, who.ownerGhii);
  const [shown, own, tools] = await Promise.all([
    storage.listApps({ audience, viewerGhii: who.ownerGhii, includeCommunity: audience.signedIn, limit: CANDIDATES }),
    storage.listApps({ ownerGaii: who.ownerGhii, viewerGhii: who.ownerGhii, limit: CANDIDATES }),
    listPublicAppTools(storage, config, { pricedOnly: false, reader: { owner: localAccountName(who.ownerGhii), auth: { sub: '', ...who.auth } } }),
  ]);
  const toolWords = new Map<string, string>();
  for (const t of tools) toolWords.set(t.app, `${toolWords.get(t.app) ?? ''} ${t.name} ${t.description}`);
  const refOf = (a: AppSummaryRecord) => `${a.ownerName}/${a.filename}`;
  const rows = [...new Map([...shown.apps, ...own.apps].map(a => [refOf(a), a])).values()].filter(a => refOf(a) !== opts.except);
  const needed = query.words.length <= 2 ? 1 : Math.max(2, Math.ceil(query.words.length * SHARE));
  const best = rankByPurpose(rows, query, a => ({
    name: `${a.manifest.name ?? ''} ${appDisplayName(a.filename)}`, tags: a.manifest.tags ?? [], lead: a.manifest.description ?? '', body: toolWords.get(refOf(a)) ?? '',
  })).filter(r => r.met >= needed).slice(0, opts.limit ?? MAX_SIMILAR);
  if (!best.length) return [];
  const [use, urls] = await Promise.all([
    appUseOf(storage, best.map(({ item }) => ({ ownerGhii: item.ownerGaii, filename: item.filename }))),
    resolveAppUrls(config, storage, best.map(({ item }) => ({ owner: item.ownerName, filename: item.filename }))),
  ]);
  return best.map(({ item: a }) => {
    const used = use.get(useKey(a.ownerGaii, a.filename));
    return {
      app: refOf(a), name: a.manifest.name || a.filename, description: a.manifest.description ?? '', url: urls[refOf(a)] ?? null,
      made_by: a.ownerName, yours: a.ownerGaii === who.ownerGhii, state: stateOf(used), teams: used?.teams.length ?? 0, forkable: a.forkable === true,
    };
  });
}

/** The same rows with the content risk marks of another account's name and description, for an AI (content/app-words-risk.ts). */
export const similarForReader = (
  deps: { storage: Storage; config: AimeatConfig }, reader: RiskReader | null, rows: readonly SimilarApp[],
): Promise<{ rows: Array<SimilarApp & RiskFields>; warning: RiskFields }> =>
  appRowsForReader(deps, reader, rows, r => ({ owner: r.made_by, filename: r.app.slice(r.made_by.length + 1), words: [r.name, r.description] }));

/**
 * For the answer of an app's first publish: the similar apps of others, or nothing. Best-effort, because
 * the publish has already happened. `reader` is who reads the answer, and the apps are the ones they may
 * see: a builder is not the app's owner, and an organism may not admit the owner's agent. A publish names
 * its reader always; without one the apps are the owner's.
 */
export async function similarStep(
  deps: { storage: Storage; config: AimeatConfig }, ownerName: string, app: { filename: string; name?: string; description?: string },
  reader: RiskReader | null = null,
): Promise<{ similar_apps: Array<SimilarApp & RiskFields>; similar_apps_note: string; content_risk_warning?: string } | undefined> {
  try {
    const who = reader
      ? { auth: { sub: reader.principal, owner: localAccountOf(reader.ownerGhii) ?? undefined }, ownerGhii: reader.ownerGhii }
      : { auth: { sub: ownerName, owner: ownerName }, ownerGhii: `${ownerName}@${deps.config.nodeId}` };
    const rows = (await similarApps(deps, who, `${app.name ?? ''} ${app.description ?? ''}`, { except: `${ownerName}/${app.filename}` }))
      .filter(r => !r.yours && r.made_by !== ownerName);
    if (!rows.length) return undefined;
    const marked = await similarForReader(deps, reader, rows);
    return {
      similar_apps: marked.rows,
      similar_apps_note: 'Apps of other people here that look alike. Tell your owner about them once: they may join forces with the maker, or say in the description what is different here. Nothing has to change.',
      ...(marked.warning.content_risk_warning ? { content_risk_warning: marked.warning.content_risk_warning } : {}),
    };
  } catch (err) {
    logger.warn('similarStep: the similar apps were left out of the publish answer', { error: String(err) });
    return undefined;
  }
}
