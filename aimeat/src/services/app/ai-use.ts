/**
 * @file src/services/app/ai-use.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person's own AI can use on one published app, counted for the "Use with your
 *   AI" mark on the served app and its guide page (/v1/use-with-ai/:owner/:filename).
 *
 *   An app's tools and the skills bound to it were findable only by a machine: the noscript block,
 *   llms.txt, /.well-known/mcp.json and the public WebMCP listing. A person who opened the app saw
 *   the AI label and nothing that said their AI could work the app (Jouni, 2026-10-09). The mark
 *   says so, and it is served only when there is something to use: at least one public tool or one
 *   public bound skill.
 *
 *   THE SAME PUBLIC FACTS THE WEBMCP LISTING SERVES. The tools are the app's public tool manifest
 *   read through publicManifestTools, the listing's own gate, the skills are what
 *   listSkillsByBinding gives a caller who is not signed in, and an app the listing refuses (an
 *   access code, an operator hide, a pacing amount to take first) gets no mark: appHiddenFromPublicSurfaces is that
 *   listing's own test, moved here so the two cannot disagree.
 * @structure
 *   - appHiddenFromPublicSurfaces(config, app) — the WebMCP listing's refusal test
 *   - aiUseGuideUrl(config, owner, filename) — the guide page's address
 *   - appAiUse(storage, config, app) — the counts, or null when no mark is owed
 * @usage
 *   const aiUse = await appAiUse(storage, config, app);   // → applyServeMarks({ aiUse: … })
 * @version-history
 *   2026-12-16 -- appHiddenFromPublicSurfaces says that an app with an audience is decided per reader by
 *     the WebMCP listing (decision 2026-12-17); its answer is the same.
 *   2026-12-07 -- The tools are counted from a manifest at the signed-in level on a closed node.
 *   2026-11-28 --The skills are counted by who the app is offered to (readableByAudience): an
 *     owner-only skill on an app only its owner is offered, and an organism's skill on that
 *     organism's app, count as a public skill does. The owner of a personal app found no mark on
 *     it although its skill was bound (Jouni, 2026-11-28).
 *   2026-11-04 -- The cached counts carry the app owner's memory tag, so a change to the tool manifest
 *     that only the owner reads still drops them (codebase analysis 2026-11-03, item C4).
 *   v1.0.1 -- 2026-10-11 -- The gated test reads the app's pacing amount (appIsPaced); a morsel is pacing, not a price.
 *   v1.0.0 -- 2026-10-09 -- Initial (wish-ai-skill-and-ai-app-tool-badges-on-a-published-app-with-a-pa).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import { appToolsKey } from '../../models/app-tool-schemas.js';
import { publicManifestTools } from '../../commerce/app-tool-catalog.js';
import { listSkillsByBinding } from '../skills.js';
import { cached, TTL } from '../cache.js';
import { logger } from '../../utils/logger.js';
import { localAccountName } from '../../utils/gaii.js';
import { appAiUseOn, type AppAiUse } from '../../utils/app-ai-use-badge.js';
import { appIsPaced } from '../app-record/pacing.js';
import { legalAudienceOf } from '../app-build/legal-readiness.js';
export type { AppAiUse } from '../../utils/app-ai-use-badge.js';

/** The fields of an app record the decision reads. */
type AppFacts = Pick<AppRecord, 'ownerName' | 'ownerGaii' | 'filename' | 'accessCode' | 'operatorHidden' | 'manifest' | 'access' | 'parked' | 'community'>;

/**
 * True when an app must not be described on a public surface (gated, taken first for its pacing
 * amount, or moderated away), whoever asks. An app opened to signed-in people or to one organism is
 * described to the readers its audience admits: the WebMCP listing asks that of the reader
 * (routes/webmcp.ts, read-gate.ts signInGateOf), and the mark is drawn on a page served only to them.
 */
export function appHiddenFromPublicSurfaces(
  config: Pick<AimeatConfig, 'marketplaceEnabled'>, app: Pick<AppRecord, 'accessCode' | 'operatorHidden' | 'manifest'>,
): boolean {
  if (app.accessCode) return true;
  if (app.operatorHidden) return true;
  if (appIsPaced(config, app.manifest)) return true;
  return false;
}

/**
 * Whether the people this app is offered to may read a skill of that visibility. The mark is
 * written into the page at serve time, for whoever opens it, so it counts by the app's audience
 * and not by one reader: a public skill always; a skill readable by its owner alone on an app only
 * the owner is offered (unlisted and for signed-in members); a skill of one organism on an app
 * offered to that organism's members. The guide page lists what the signed-in reader may read.
 */
function readableByAudience(app: AppFacts, visibility: string | undefined): boolean {
  if (visibility === 'public') return true;
  if (visibility === 'owner') return legalAudienceOf(app) === 'nobody-else';
  return typeof app.access === 'string' && app.access.startsWith('organism:') && visibility === app.access;
}

/** The guide page for one app: how a person's AI, an agent or a program uses it. */
export function aiUseGuideUrl(config: Pick<AimeatConfig, 'baseUrl'>, owner: string, filename: string): string {
  return `${config.baseUrl.replace(/\/+$/, '')}/v1/use-with-ai/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}`;
}

/**
 * The counts behind the mark, or null when no mark is owed: the owner switched it off, the app is
 * hidden from public surfaces, or it has no public tool and no public bound skill. A storage error
 * reads as no mark, because the mark is an offer and the app must still be served.
 */
export async function appAiUse(storage: Storage, config: AimeatConfig, app: AppFacts): Promise<AppAiUse | null> {
  if (!appAiUseOn(app.manifest)) return null;
  if (appHiddenFromPublicSurfaces(config, app)) return null;
  try {
    const binding = `app:${app.ownerName}/${app.filename}`;
    // One app is served many times, so the two counts are cached together. The event bus evicts
    // them on a write: the tool manifest is a memory record (domain:memory), a skill publish says
    // domain:skills, a republish says domain:apps. The 60-second TTL is the backstop only.
    const { tools, skills } = await cached(`appaiuse:${app.ownerGaii}:${app.filename}`, TTL.dashboard, async () => ({
      tools: publicManifestTools(await storage.getMemory(app.ownerGaii, appToolsKey(app.filename)), config)?.length ?? 0,
      skills: (await listSkillsByBinding(storage, config, binding, { ownerName: app.ownerName })).filter(s => readableByAudience(app, s.visibility)).length,
      // The tool manifest is the app owner's record at whatever level the owner keeps it: the owner's
      // tag drops the counts when only the owner reads the changed record (process-buffers.ts).
    }), ['domain:memory', `owner:${localAccountName(app.ownerGaii)}:memory`, 'domain:skills', 'domain:apps']);
    if (tools + skills === 0) return null;
    return { tools, skills, guideUrl: aiUseGuideUrl(config, app.ownerName, app.filename) };
  } catch (err) {
    logger.warn('app-ai-use: counting failed, the app is served without the mark', {
      app: `${app.ownerName}/${app.filename}`, error: (err as Error).message,
    });
    return null;
  }
}
