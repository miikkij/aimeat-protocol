/**
 * @file src/services/app-space/live.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which open live streams hear that a row space, a key or a file of an app's own space
 *   changed. The frame carries only the domain (`appspace:<appId>/<space>`, `.../keys:<key>`,
 *   `.../files:<path>`; part-live.ts), but the name and its timing say that somebody wrote there, so a
 *   stream hears it only when its holder reads that part: the same audiences as a read (rows-access.ts,
 *   access.ts), decided once per stream and app and kept for a short while, because a busy board
 *   changes many times a second and a person's standing in an app does not.
 *
 *   WHO HEARS WHAT. A row space whose audience is public: every stream, also a visitor's. The rest:
 *   - a person in person, and the app's own token for its person: by that person's standing (the
 *     owner and the co-developers every audience, a roster member public, signed-in and members, any
 *     other account public and signed-in);
 *   - an agent with `memory:read`: by the agent's own standing, as its reads are; without it, public;
 *   - a token of another app, an ecosystem app, a visitor from another node, the anonymous principal
 *     and a stream without an account: public only.
 *   The draft side: the builders who write it, and nobody else.
 *   An app the operator hid, and one only its owner opens: its owner, and nobody else. A change there
 *   is sent to the builders' audience whatever the part declares (part-live.ts, rows.ts), so a public
 *   one asks this too. An app that only its owner's closed account closes and that is opened to one
 *   organism: its owner, and that organism's active members as before.
 * @structure StreamHolder · appSpaceHearing(storage, holder) → (evt) => Promise<boolean>
 * @usage const hears = appSpaceHearing(storage, holder); if (await hears(evt.appSpace)) queue(evt.domain);
 * @version-history
 *   2026-12-28 — The organism's members go on hearing an app of a closed account (security review portion 85, C-4).
 *   v1.3.0 — 2026-12-26 — The same for an app only its owner opens.
 *   v1.2.0 — 2026-12-22 — A stream hears nothing of an app the operator hid, its owner's excepted
 *     (security review portion 30, F-55b22dea49).
 *   v1.1.0 — 2026-12-09 — The same decision serves a key's and a file's event (part-live.ts; app space phase 5).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 2).
 */
import type { Storage } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import type { AppSpaceAudience } from '../data-map-record/app-space-parts.js';
import { effectiveDevLevel, mayAct } from '../app-rights/dev-grant.js';
import { getMember } from '../app-members/members.js';
import { appClosureOf, keptForCaller } from '../app-access/access.js';
import { equalAppId } from '../app-record/record-keys.js';
import { localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';

/** Who holds a stream, as the ticket froze it at mint time (routes/sse.ts). */
export interface StreamHolder {
  /**
   * owner = a person's own session; app = an app's token for its person; agent = an agent;
   * other = an ecosystem app, a visitor from another node or the anonymous principal; visitor = no account.
   */
  kind: 'owner' | 'app' | 'agent' | 'other' | 'visitor';
  /** The resolved identity: the person's GHII for owner and app, the agent's GAII for agent. */
  principal: string;
  /** The `app` claim of an app token (`owner/filename`). */
  appClaim?: string;
  /** Whether an agent's scopes include memory:read. */
  memoryRead?: boolean;
}

interface Standing { live: readonly AppSpaceAudience[]; draft: boolean }

const PUBLIC_ONLY: Standing = { live: ['public'], draft: false };
const NOTHING: Standing = { live: [], draft: false };
const ALL: readonly AppSpaceAudience[] = ['public', 'signed-in', 'members', 'builders'];
/** How long one stream trusts its answer for one app. */
const STANDING_TTL_MS = 30_000;

async function standingOf(storage: Storage, holder: StreamHolder, app: AppIdentityRow): Promise<Standing> {
  if (holder.kind === 'visitor' || holder.kind === 'other' || !holder.principal) return PUBLIC_ONLY;
  if (holder.kind === 'app' && !(holder.appClaim && equalAppId(holder.appClaim, `${app.ownerName}/${app.filename}`))) return PUBLIC_ONLY;
  if (holder.kind === 'agent' && !holder.memoryRead) return PUBLIC_ONLY;
  if (ownerGhiiOf(holder.principal) === app.ownerGhii) return { live: ALL, draft: true };
  const closure = await appClosureOf(storage, app);
  if (closure && !(await keptForCaller(storage, closure, { sub: holder.principal, owner: localAccountOf(holder.principal) ?? undefined }))) return NOTHING;
  const dev = await effectiveDevLevel(storage, { owner: app.ownerName, filename: app.filename, principal: holder.principal });
  if (dev) return { live: ALL, draft: mayAct(dev.level, 'draft') };
  const member = (await getMember(storage, `${app.ownerName}/${app.filename}`, holder.principal)) !== null;
  return { live: member ? ['public', 'signed-in', 'members'] : ['public', 'signed-in'], draft: false };
}

/**
 * The test one stream applies to an app space change. Never throws: a standing it cannot read tells
 * the stream nothing, and says so in the log.
 */
export function appSpaceHearing(
  storage: Storage, holder: StreamHolder,
): (evt: { appId: string; side: 'live' | 'draft'; audience: string }) => Promise<boolean> {
  const known = new Map<string, { standing: Standing; at: number }>();
  return async (evt) => {
    if (evt.side === 'live' && evt.audience === 'public') return true;
    try {
      let entry = known.get(evt.appId);
      if (!entry || Date.now() - entry.at >= STANDING_TTL_MS) {
        const app = await storage.getAppIdentity(evt.appId);
        if (!app) return false;
        entry = { standing: await standingOf(storage, holder, app), at: Date.now() };
        known.set(evt.appId, entry);
      }
      return evt.side === 'draft' ? entry.standing.draft : entry.standing.live.includes(evt.audience as AppSpaceAudience);
    } catch (err) {
      logger.warn('app space live: the stream holder\'s standing was unread, the change is not sent to this stream', { appId: evt.appId, error: String(err) });
      return false;
    }
  };
}
