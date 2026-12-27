/**
 * @file src/services/publish-decisions/cap-recheck.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An approved publish request is held to the label's audience cap again before it is
 *   applied (plan doc-mvdipuyqraas, L3.3). The door asked the cap before it filed the request, but the
 *   label may have risen since, or the request was filed before the label had a cap: a request never
 *   carries content past a cap. decide.ts asks this before the applier and settles a refused request
 *   with 409 LABEL_CAPS_AUDIENCE, saying why.
 *
 *   WHICH KINDS. The ones whose target is classifiable content or a container: a memory record, a
 *   stored file, a board, an organism, an app, a workspace share, and the records of a knowledge
 *   package (its manifest and its entries are memory records, held to their own labels as PUT
 *   /v1/memory holds them; knowledgeCapRefusal, which the knowledge routes ask too). A knowledge
 *   package's records are held to their own labels' caps (decided 2026-12-14); the package as a
 *   container and a data package have no cap of their own yet (decision 10.4 of the plan); a skill, a
 *   cortex library, a personal welcome page and a company front page carry no classification. Those pass.
 *
 *   The level each kind would get is the one its applier sets: public for a record, a file, a board
 *   and an organism; for an app, what the one held-back field makes it; for a workspace share, the
 *   share with the held-back body merged in, as setWorkspaceShareOp merges it.
 * @structure KnowledgeRaise · knowledgeCapRefusal(ctx, by, ownerGaii, raises, where) · requestCapRefusal(ctx, ownerGhii, request, by)
 * @usage
 *   const capped = await requestCapRefusal(ctx, ownerGhii, request, { principal: by, kind: 'human' });
 *   if (capped) → settle outdated, answer 409 LABEL_CAPS_AUDIENCE
 * @version-history
 *   2026-12-14 — A consent request (recipient `*`) is held to the label cap of each record, file and
 *     board its pattern opens (consent/everyone-cap.ts): it fell to the default branch and opened a
 *     capped record to everyone on approval (decision of 2026-12-14).
 *   2026-12-14 — The header states the decision of 2026-12-14: a knowledge package's records are held
 *     to their own labels' caps. No code change.
 *   2026-12-14 — A knowledge request holds its manifest and named entries to their labels' caps, and
 *     knowledgeCapRefusal is the one check the knowledge sharing routes ask too: an entry or a package
 *     went public past its label's cap through them while PUT /v1/memory refused the same record
 *     (coherence review C1).
 *   2026-12-12 — An organism's member list request is held to the cap from nothing, as the update that
 *     asked for it is (unit review 2026-12-10, F-2e3968a51c).
 *   2026-11-01 — shareAfter merges the request's end dates, so the recheck sees a page whose passed end
 *     the request removes or moves as opened (secaudit2026oct31w2 round 12, openTargets ended-until).
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvdipuyqraas, L3.3).
 */
import type { AppRecord } from '../../storage/interface.js';
import { appListingOf } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import type { ResolvedShare } from '../../routes/organisms/share-types.js';
import {
  audienceCapOf, audienceOfVisibility, audienceOfOrganism, capRefusalOf, type CapOptions,
} from '../classification/audience-cap.js';
import { appTarget, boardTarget, organismTarget } from '../classification/containers.js';
import { fileTarget, memoryTarget } from '../classification/labels.js';
import { knowledgeEntryKey } from '../knowledge/sharing.js';
import { appAudienceOf } from '../app/publish-gate.js';
import { readShareMetaOf } from '../workspace/share.js';
import { shareCapRefusal } from '../workspace/operations/share-gate.js';
import { everyoneConsentCapRefusal } from '../consent/everyone-cap.js';
import type { PublishRequest, PublishStoreCtx } from '../publish-requests/store.js';
import { logger } from '../../utils/logger.js';

type Refusal = { ok: false; status: 409; code: string; message: string };

/** The app after the one change a request names, as its applier makes it. */
function appAfter(app: AppRecord, field: string): Parameters<typeof appAudienceOf>[0] {
  const listing = appListingOf(app);
  return {
    accessCode: field === 'access_code' ? null : app.accessCode,
    access: field === 'open_to' ? null : app.access,
    parked: field === 'listing' ? false : listing !== 'listed',
    community: field === 'listing' ? false : listing === 'community',
  };
}

/**
 * The share with a request's held-back body merged in, as setWorkspaceShareOp merges a body: its end
 * dates too (a date sets the end, null removes it), so a page whose passed end the request removes is
 * held to its label as opened.
 */
function shareAfter(prev: ResolvedShare, body: Record<string, unknown>): ResolvedShare {
  const until: Record<string, string> = { ...prev.until };
  const untilIn = body.until && typeof body.until === 'object' && !Array.isArray(body.until) ? body.until as Record<string, unknown> : {};
  for (const [k, d] of Object.entries(untilIn)) { if (d === null) delete until[k]; else if (typeof d === 'string') until[k] = d; }
  return {
    ...prev,
    public: typeof body.public === 'boolean' ? body.public : prev.public,
    spaces: { ...prev.spaces, ...((body.spaces as Record<string, boolean> | undefined) ?? {}) },
    docs: { ...prev.docs, ...((body.docs as Record<string, boolean> | undefined) ?? {}) },
    access: (body.access as ResolvedShare['access'] | undefined) ?? prev.access,
    until,
  };
}

/** One knowledge record a change raises: its memory key, its level now and the level it gets. */
export interface KnowledgeRaise { key: string; from: unknown; to: unknown }

/**
 * The label cap of the knowledge records a change raises: a package's manifest when its audience
 * widens and an entry's own record when its visibility widens. Both are memory records with a label
 * address, and PUT /v1/memory holds the same record to the same cap (memory-gate/publish-gate.ts
 * memoryCapRefusal), so the knowledge routes and an approved knowledge request ask it here
 * (coherence review C1, 2026-12-14). Null when every raise is allowed; else the first 409.
 */
export async function knowledgeCapRefusal(
  ctx: PublishStoreCtx, by: CapOptions['by'], ownerGaii: string, raises: readonly KnowledgeRaise[], where: string,
): Promise<Refusal | null> {
  for (const r of raises) {
    const refused = capRefusalOf(await audienceCapOf(ctx, memoryTarget(ownerGaii, r.key), audienceOfVisibility(r.to), {
      from: audienceOfVisibility(r.from), by, where,
    }));
    if (refused) return refused;
  }
  return null;
}

/** The records an approved knowledge request raises to public: the manifest for a listing, and each named entry. */
async function knowledgeRaises(ctx: PublishStoreCtx, request: PublishRequest): Promise<{ ns: string; raises: KnowledgeRaise[] } | null> {
  const ns = String(request.target.namespace ?? '');
  const packageId = String(request.target.package_id ?? '');
  if (!ns || !packageId) return null;
  const manifestKey = `packages/${packageId}/manifest`;
  const manifest = await ctx.storage.getMemoryMeta(ns, manifestKey);
  if (!manifest) return null;
  const raises: KnowledgeRaise[] = request.change.field === 'audience' ? [{ key: manifestKey, from: manifest.visibility, to: 'public' }] : [];
  let entries: Record<string, unknown>;
  try {
    entries = JSON.parse(String(request.target.entries ?? '{}')) as Record<string, unknown>;
  } catch (err) {
    // A damaged entry list raises nothing here: apply-knowledge.ts refuses the request with its own
    // reason before anything is written.
    logger.warn('cap-recheck: a knowledge request carries an entry list that does not parse', { id: request.id, error: String(err) });
    return { ns, raises };
  }
  for (const key of Object.keys(entries ?? {})) {
    const full = knowledgeEntryKey(packageId, key);
    const entry = await ctx.storage.getMemoryMeta(ns, full);
    if (entry) raises.push({ key: full, from: entry.visibility, to: 'public' });
  }
  return { ns, raises };
}

/** Null when the request's target may have the level its approval gives; else the 409. */
export async function requestCapRefusal(
  ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest, by: CapOptions['by'],
): Promise<Refusal | null> {
  const t = request.target;
  const where = `publish request ${request.id}`;
  switch (request.kind) {
    case 'memory': {
      const ns = String(t.namespace ?? '');
      const record = ns ? await ctx.storage.getMemory(ns, String(t.key ?? '')) : null;
      if (!record) return null;
      return capRefusalOf(await audienceCapOf(ctx, memoryTarget(ns, record.key), 'public', { from: audienceOfVisibility(record.visibility), by, where }));
    }
    case 'file': {
      const owner = String(t.owner ?? '');
      const file = owner ? await ctx.storage.getStorageFileMeta(owner, String(t.key ?? '')) : null;
      if (!file) return null;
      return capRefusalOf(await audienceCapOf(ctx, fileTarget(owner, file.key, file.workspaceRef), 'public', { from: audienceOfVisibility(file.visibility), by, where }));
    }
    case 'board': {
      const board = await ctx.storage.getBoard(String(t.board_id ?? ''));
      if (!board) return null;
      return capRefusalOf(await audienceCapOf(ctx, boardTarget(board), 'public', { from: audienceOfVisibility(board.visibility), by, where }));
    }
    case 'organism': {
      const organism = await ctx.storage.getOrganism(String(t.organism_id ?? ''));
      if (!organism) return null;
      // The member list alone is held to the cap from nothing, as the update that asked for it was.
      const from = request.change.field === 'member_visibility' ? null : audienceOfOrganism(organism.visibility);
      return capRefusalOf(await audienceCapOf(ctx, organismTarget(organism.id), 'public', { from, by, where }));
    }
    case 'app': {
      const filename = String(t.filename ?? '');
      const app = filename ? (await ctx.storage.getApp(ownerGhii, filename)) ?? (await ctx.storage.getAppByOwnerName(localAccountName(ownerGhii), filename)) : null;
      if (!app) return null;
      return capRefusalOf(await audienceCapOf(ctx, appTarget(app.ownerGaii, app.filename), appAudienceOf(appAfter(app, request.change.field)), {
        from: appAudienceOf(app), by, where,
      }));
    }
    case 'workspace-share': {
      const orgId = String(t.organism_id ?? '');
      const ws = String(t.ws ?? '');
      const body = request.change.to;
      if (!orgId || !ws || !body || typeof body !== 'object') return null;
      const prev = await readShareMetaOf(ctx.storage, ctx.config, orgId, ws);
      return shareCapRefusal(ctx, orgId, ws, prev, shareAfter(prev, body as Record<string, unknown>), true, by);
    }
    case 'knowledge': {
      const k = await knowledgeRaises(ctx, request);
      return k ? knowledgeCapRefusal(ctx, by, k.ns, k.raises, where) : null;
    }
    case 'consent': {
      // A consent to everyone: each record, file and board its pattern opens, as grantConsent asks it.
      const ns = String(t.namespace ?? '');
      const pattern = String(t.pattern ?? '');
      return ns && pattern ? everyoneConsentCapRefusal(ctx, ns, pattern, by, where) : null;
    }
    default:
      return null;
  }
}
