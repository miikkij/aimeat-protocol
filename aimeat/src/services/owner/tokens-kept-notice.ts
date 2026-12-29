/**
 * @file src/services/owner/tokens-kept-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description After a password reset, a password change or "sign out everywhere", the person is told
 *   which credentials still act in their name (secaudit2026oct26,
 *   owner-session.ts:endPersonSessionsAfterPasswordChange:owner-level-pat-session-survives-reset).
 *
 *   An access token made with "Full" (grant_owner) or the operator level is a durable credential the
 *   person made for a program, and none of these three acts ends it: ending them would stop every
 *   program the person runs on one. But a reset is what a person does when someone else may have
 *   had the account, and such a token is how that someone would keep it. So the act stays as it is,
 *   and the person gets a bell notice that names each such token and opens the Access page, where
 *   each one is removed with one press.
 *
 *   The same holds for the limited access tokens, the apps the person allowed to act for them, the
 *   outside apps and the agents: each keeps working after the act, and each could be one an intruder
 *   made. The notice names them by count, with the page where the person removes each kind (Access,
 *   Outside apps, Agents), also when no Full token exists (Jouni, 2026-12-15; F-408185c39a). An
 *   account with nothing left gets no notice.
 * @structure OWNER_TOKENS_KEPT_TYPE · KeptOthers · ownerTokensKeptNotice · tellOwnerTokensKept
 * @usage void tellOwnerTokensKept(storage, config, ownerName);
 * @version-history
 *   2026-12-29 — The count of agents leaves out the holder of a computer's connection.
 *   2026-12-15 — The notice also counts the limited access tokens, the apps, the outside apps and the
 *     agents that keep working, with the page for each, and is sent when only those are left; the
 *     line naming the Full tokens reads as before (F-408185c39a). The agents are read through
 *     loadOwnerAgents, as every other owner agent list in services/ is.
 *   v1.0.0 — 2026-10-27 — Initial (secaudit2026oct26).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PatRecord } from '../../storage/repositories/pat.repository.js';
import { notify, type NotifyInput } from '../notify.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { withoutAnchors } from '../agent-record/anchor.js';
import { logger } from '../../utils/logger.js';

export const OWNER_TOKENS_KEPT_TYPE = 'owner_tokens_kept';

const ACCESS_PAGE = '/v1/profile#access';
const AGENTS_PAGE = '/v1/profile#agents';
const OUTSIDE_APPS_PAGE = '/v1/profile#ecosystem-apps';

/** What else keeps acting for the person after the act, besides the access tokens. */
export interface KeptOthers {
  /** The person's agents. */
  agents: number;
  /** The apps the person allowed to act for them (app grants not revoked). */
  apps: number;
  /** The outside apps (ecosystem apps) approved or active. */
  outside: number;
}

const NONE: KeptOthers = { agents: 0, apps: 0, outside: 0 };

const live = (p: PatRecord, now: number): boolean => !p.revoked && (!p.expiresAt || Date.parse(p.expiresAt) > now);

/** The access tokens that act as the person (Full or operator level) and still work at `now`. */
function ownerLevel(pats: PatRecord[], now: number): PatRecord[] {
  return pats.filter(p => live(p, now) && (p.grantOwner || p.grantOperator));
}

/** The limited access tokens that still work at `now`. */
function limitedLevel(pats: PatRecord[], now: number): PatRecord[] {
  return pats.filter(p => live(p, now) && !p.grantOwner && !p.grantOperator);
}

/** The bell notice naming the Full tokens and counting the rest; null when nothing is left to name. */
export function ownerTokensKeptNotice(pats: PatRecord[], now = Date.now(), others: KeptOthers = NONE): NotifyInput | null {
  const kept = ownerLevel(pats, now);
  const limited = limitedLevel(pats, now).length;
  const rest = limited + others.agents + others.apps + others.outside;
  if (kept.length === 0 && rest === 0) return null;
  const open = { id: 'open', label: 'Open the Access page', kind: 'navigate' as const, link: ACCESS_PAGE, i18n: { key: `${OWNER_TOKENS_KEPT_TYPE}.open` } };
  if (rest === 0) {
    const names = kept.map(p => `"${p.label}"`).join(', ');
    return {
      type: OWNER_TOKENS_KEPT_TYPE,
      title: 'Your access tokens still work',
      body: `Signing out and a new password do not end your access tokens. These can still act as you: ${names}. `
        + 'If you do not know one of them, remove it on your Access page.',
      link: ACCESS_PAGE,
      i18n: { key: OWNER_TOKENS_KEPT_TYPE, vars: { names, count: kept.length } },
      actions: [open],
    };
  }
  const counts = { limited, agents: others.agents, apps: others.apps, outside: others.outside };
  const list = `limited access tokens (${limited}), apps (${others.apps}), outside apps (${others.outside}) and agents (${others.agents})`;
  const where = 'If you do not know one of them, remove it: tokens and apps on your Access page, outside apps on your Outside apps page, agents on your Agents page.';
  const actions = [
    ...(limited || others.apps || kept.length ? [open] : []),
    ...(others.outside ? [{ id: 'outside', label: 'Open the Outside apps page', kind: 'navigate' as const, link: OUTSIDE_APPS_PAGE, i18n: { key: `${OWNER_TOKENS_KEPT_TYPE}.outside` } }] : []),
    ...(others.agents ? [{ id: 'agents', label: 'Open the Agents page', kind: 'navigate' as const, link: AGENTS_PAGE, i18n: { key: `${OWNER_TOKENS_KEPT_TYPE}.agents` } }] : []),
  ];
  const link = actions[0]?.link ?? ACCESS_PAGE;
  if (kept.length) {
    const names = kept.map(p => `"${p.label}"`).join(', ');
    return {
      type: OWNER_TOKENS_KEPT_TYPE,
      title: 'Your access tokens, apps and agents still work',
      body: `Signing out and a new password do not end your access tokens. These can still act as you: ${names}. `
        + `These also keep working: ${list}. ${where}`,
      link,
      i18n: { key: `${OWNER_TOKENS_KEPT_TYPE}_more`, vars: { names, count: kept.length, ...counts } },
      actions,
    };
  }
  return {
    type: OWNER_TOKENS_KEPT_TYPE,
    title: 'Your access tokens, apps and agents still work',
    body: `These keep working when you sign out or change your password: ${list}. ${where}`,
    link,
    i18n: { key: `${OWNER_TOKENS_KEPT_TYPE}_others`, vars: { count: 0, ...counts } },
    actions,
  };
}

/** What else of the person keeps working: their agents, the app grants not revoked and the outside apps approved. */
async function keptOthers(storage: Storage, ownerName: string): Promise<KeptOthers> {
  const [agents, grants, outside] = await Promise.all([
    loadOwnerAgents(storage, ownerName),
    storage.listAppGrantsByOwner(ownerName),
    storage.getEcosystemAppsByOwner(ownerName),
  ]);
  return {
    agents: withoutAnchors(agents).length,
    apps: grants.filter(g => !g.revoked).length,
    outside: outside.filter(e => e.status === 'approved' || e.status === 'active').length,
  };
}

/** Tell the person, in the bell, what still acts in their name. Never throws: the act already stands. */
export async function tellOwnerTokensKept(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, ownerName: string): Promise<void> {
  try {
    const notice = ownerTokensKeptNotice(await storage.listPats(ownerName), Date.now(), await keptOthers(storage, ownerName));
    if (notice) await notify(storage, `${ownerName}@${config.nodeId}`, notice);
  } catch (err) {
    logger.warn('owner-tokens-kept: the person could not be told which credentials still work', { owner: ownerName, error: String(err) });
  }
}
