/**
 * @file src/services/boards-read/read-scope.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permission an app, an agent or an ecosystem app needs to read a board that is not
 *   open to everyone: social:read ("Read boards you can access"), and the once-per-node step that keeps
 *   the ones that were here before the question was asked.
 *
 *   WHY. The board reads asked who the caller is and not what the person allowed it, so an app allowed
 *   one other thing read every private, shared and organism board of the person, although the consent
 *   page has a permission by that name (security review portion 32, F-6e6b042596). The person in person,
 *   a visitor and a caller with no sign-in are not asked. A public or system board is never asked about.
 *
 *   WHO KEEPS READING. A published app's permissions change only when its author publishes it again, and
 *   an agent's only when its person changes them, so what worked before the step goes on working: an app
 *   with a version published before it, and an agent or ecosystem app made before it. The record holds the
 *   time alone; the check compares it with the caller's own record, so a new app or agent under a
 *   released name is new and is asked.
 *
 *   WHEN. Once, under `system@<nodeId>` (services/once-only-step.ts), awaited before the node serves
 *   (server-bootstrap/once-only-keep-steps.ts).
 * @structure BOARD_READ_WORD · BOARD_READ_KEEP_KEY · keepBoardReadersOnce · closedBoardScopeRefusal
 * @usage
 *   const refusal = isOpenBoard(board) ? null : await closedBoardScopeRefusal(deps, auth);
 * @version-history
 *   2026-12-27 — A board of a closed account the node withholds is not open (consumer accounts phase 5).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32, F-6e6b042596).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, BoardRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { allowanceAppId } from '../app-record/scope-allowance-store.js';
import { credentialKind } from '../caller-facts.js';
import { ownerWithheld } from '../../storage/withheld.js';
import { claimOnceOnlyStep, keptBefore, madeBefore } from '../once-only-step.js';
import { serviceAsk } from '../permission-ask.js';
import type { BoardSessionAuth } from './keeper.js';

/** The permission, as the consent page names it. */
export const BOARD_READ_WORD = 'social:read';
/** The record under `system@<nodeId>` that holds the time the question began. */
export const BOARD_READ_KEEP_KEY = 'migrations.board-read-scope-keep';

/** Is the board read by everyone, signed in or not? A closed account's board is not, where the node withholds it. */
export function isOpenBoard(board: Pick<BoardRecord, 'visibility' | 'ownerGaii'>): boolean {
    return (board.visibility === 'public' || board.visibility === 'system') && !ownerWithheld(board.ownerGaii);
}

/** Record when the board reads began to ask the permission, once per node. */
export async function keepBoardReadersOnce(
    storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, opts: { existedBefore?: string } = {},
): Promise<{ ran: boolean }> {
    const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, BOARD_READ_KEEP_KEY);
    if (!claim) return { ran: false };
    try {
        await claim.finish({ at: new Date(keptBefore(claim, opts.existedBefore)).toISOString(), word: BOARD_READ_WORD });
    } catch (err) {
        await claim.release();
        throw err;
    }
    return { ran: true };
}

/** The refusal of a closed board for a caller the person did not allow to read boards, else null. */
export async function closedBoardScopeRefusal(
    deps: { storage: Storage; config: AimeatConfig },
    auth: BoardSessionAuth | null | undefined,
): Promise<{ status: 403; code: 'SCOPE_DENIED'; message: string; scopeNeeded: string[] } | null> {
    if (!auth?.sub) return null;
    const kind = credentialKind(auth);
    if (kind !== 'app' && kind !== 'agent' && kind !== 'ecosystem') return null;
    if (scopeIsCovered([...(auth.scopes ?? [])], BOARD_READ_WORD)) return null;
    const kept = await readBefore(deps, kind, auth.sub, auth.app_grant).catch((err: unknown) => {
        logger.warn('board reads: the keep record could not be read; the caller is asked for the permission', { error: String(err) });
        return false;
    });
    if (kept) return null;
    const ask = kind === 'agent' ? serviceAsk(auth.sub, [BOARD_READ_WORD], deps.config.baseUrl) : null;
    return {
        status: 403, code: 'SCOPE_DENIED', scopeNeeded: [BOARD_READ_WORD],
        message: `This board is not open to everyone, and reading it needs the permission ${BOARD_READ_WORD}. ${ask?.text ?? 'The person who uses this app allows it there.'} Public boards can be read without it.`,
    };
}

/** Was this caller here before the question began? */
async function readBefore(
    { storage, config }: { storage: Storage; config: AimeatConfig },
    kind: 'app' | 'agent' | 'ecosystem', sub: string, appGrantId: string | undefined,
): Promise<boolean> {
    const value = (await storage.getMemory(`system@${config.nodeId}`, BOARD_READ_KEEP_KEY))?.value as { at?: unknown } | undefined;
    const at = typeof value?.at === 'string' ? Date.parse(value.at) : NaN;
    if (Number.isNaN(at)) return false;
    if (kind === 'agent') {
        const agent = await storage.getAgent(sub);
        return !!agent && madeBefore(agent.createdAt, at);
    }
    if (kind === 'ecosystem') {
        const eco = await storage.getEcosystemApp(sub);
        return !!eco && madeBefore(eco.createdAt, at);
    }
    const grant = appGrantId ? await storage.getAppGrant(appGrantId) : null;
    if (!grant || grant.revoked) return false;
    const appId = allowanceAppId(grant.app);
    const slash = appId.indexOf('/');
    const app = await storage.getAppByOwnerName(appId.slice(0, slash), appId.slice(slash + 1));
    if (!app) return false;
    return (await storage.listAppVersionSummaries(app.ownerGaii, app.filename)).some(v => !!v.createdAt && madeBefore(v.createdAt, at));
}
