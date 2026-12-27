/**
 * @file src/services/place/held-approval.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An action held until a person approves it: the first ask files a pending approval in
 *   the organism with a fingerprint of exactly what was asked and is refused with where it is decided;
 *   the same caller asking the same thing again after the approval passes, for ten minutes from that
 *   first use, so a record written or removed key by key passes on one approval. Asking again before
 *   a decision files no second approval. An approval unused for seven days lapses, and a declined one
 *   is told back for a day.
 *
 *   Two gates use it: a team's approval gate (services/team-record/action-gate.ts) and the agent policy of an
 *   organism and a workspace (services/place/agent-policy.ts). Moved here from the team gate
 *   unchanged in behaviour, so a team approval filed before the move still matches its fingerprint.
 * @structure HeldRefusal · HoldSpec · fingerprintOf · holdForApproval
 * @usage
 *   const held = await holdForApproval(storage, { orgId, principal, action, kind, parts, ... });
 *   if (held) → answer held.status with held.code, held.message and held.details
 * @version-history
 *   v1.1.1 — 2026-12-25 — The first-use mark and the note are written only on the approval as it was read;
 *     when it changed, it is read again (security review portion 59, F-cb62d9abe3).
 *   v1.1.0 — 2026-12-07 — `note`: the requester's note to the approver, stored on the approval and
 *     replaced when the same ask comes again with another (wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 *   v1.0.0 — 2026-12-03 — Moved out of services/team-record/action-gate.ts (gateIn) for the agent policy
 *     (wish-organismin-ja-ty-tilan-agenttis-nn-t-ja-kysy-ennen-kuin-toim).
 */
import { createHash } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import type { Storage, PendingApprovalRecord } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';

/** How long an approved ask stays usable. */
export const APPROVAL_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
/** How long an approval passes the same ask after its first use. */
export const USE_WINDOW_MS = 10 * 60 * 1000;
/** How long a declined ask is told back instead of filed again. */
const DECLINE_MEMORY_MS = 24 * 60 * 60 * 1000;

export interface HeldRefusal {
    status: 403;
    code: string;
    message: string;
    details: { approval_id: string; organism_id: string; status: 'pending' | 'rejected'; decide_url: string; retry: string } & Record<string, unknown>;
}

export interface HoldSpec {
    orgId: string;
    /** Who asks: the identity the approval names as its actor. */
    principal: string;
    /** The approval's action name; only approvals of this action and this actor are matched. */
    action: string;
    /** What kind of ask it is, part of the fingerprint. */
    kind: string;
    /** What exactly is asked, part of the fingerprint: only the same ask passes on the approval. */
    parts: unknown;
    /** What the person reads on the approval, in the node's words. */
    summary: string;
    approverRole: PendingApprovalRecord['approverRole'];
    /** Where a person decides it (a page path on this node). */
    decideUrl: string;
    /** Extra fields stored in the approval's arguments (the workspace, the act). */
    extraArguments?: Record<string, unknown>;
    /** Extra fields in the refusal's details. */
    extraDetails?: Record<string, unknown>;
    /**
     * The requester's own note to the person who decides (services/organism/operations/approval-context.ts
     * cleanApprovalNote), stored as `arguments.note`. Not part of the fingerprint: asking the same
     * thing again with a new note replaces the note of the approval that waits.
     */
    note?: string;
    codes: { required: string; declined: string };
    words: {
        required: (approvalId: string) => string;
        declined: (approvalId: string, note?: string) => string;
    };
    /** What the caller is told to do after the decision; a default when absent. */
    retry?: string;
    /** Called once when a new approval is filed. */
    onFiled?: (approvalId: string) => void;
}

export function fingerprintOf(kind: string, parts: unknown): string {
    return createHash('sha256').update(JSON.stringify([kind, parts])).digest('hex').slice(0, 40);
}

const RETRY = 'After a person approves, make the same call again with the same input; it then runs once.';

/** How many times the approvals are read again when one of them changed between the read and the write. */
const HOLD_ATTEMPTS = 5;

/** Null when the ask may run now (an approval of it is usable), else the refusal to answer. */
export async function holdForApproval(storage: Storage, spec: HoldSpec): Promise<HeldRefusal | null> {
    for (let attempt = 1; attempt < HOLD_ATTEMPTS; attempt++) {
        const answer = await answerHold(storage, spec);
        if (answer !== CHANGED) return answer;
    }
    // The approvals change faster than they are read: answered as they are, without the write that lost.
    return await answerHold(storage, spec, true) as HeldRefusal | null;
}

/** The answer of a round whose approval another write changed first. */
const CHANGED = Symbol('changed');

async function answerHold(storage: Storage, spec: HoldSpec, last = false): Promise<HeldRefusal | null | typeof CHANGED> {
    const fingerprint = fingerprintOf(spec.kind, spec.parts);
    const now = Date.now();
    const mine = (await storage.listPendingApprovals(spec.orgId))
        .filter(a => a.action === spec.action && a.actor === spec.principal && a.arguments?.fingerprint === fingerprint)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const usedAt = (a: PendingApprovalRecord) => (typeof a.arguments?.used_at === 'string' ? Date.parse(a.arguments.used_at) : null);
    const usable = mine.find(a => a.status === 'approved'
        && now - Date.parse(a.decidedAt ?? a.updatedAt) < APPROVAL_LIFETIME_MS
        && (usedAt(a) === null || now - (usedAt(a) as number) < USE_WINDOW_MS));
    if (usable) {
        // The first use starts a short window, so a record written or removed key by key (its draft,
        // its published copy, its versions) passes on one approval; after it the same ask waits again.
        if (usedAt(usable) === null) {
            // On the approval as read: a second ask at the same moment finds the first one's mark and
            // passes inside its window. In the last round only the status is asked, so that no use of an
            // approval goes unmarked.
            const marked = await storage.updatePendingApproval(usable.id,
                { arguments: { ...usable.arguments, used_at: new Date(now).toISOString() }, updatedAt: new Date(now).toISOString() },
                { status: 'approved', ...(last ? {} : { arguments: usable.arguments }) });
            if (!marked && !last) return CHANGED;
        }
        return null;
    }
    const pending = mine.find(a => a.status === 'pending');
    const latest = mine[0];
    if (!pending && latest?.status === 'rejected' && now - Date.parse(latest.decidedAt ?? latest.updatedAt) < DECLINE_MEMORY_MS) {
        return {
            status: 403, code: spec.codes.declined,
            message: spec.words.declined(latest.id, latest.resolutionNote),
            details: { approval_id: latest.id, organism_id: spec.orgId, status: 'rejected', decide_url: spec.decideUrl, retry: spec.retry ?? RETRY, ...spec.extraDetails },
        };
    }
    let id = pending?.id;
    if (pending && spec.note && pending.arguments?.note !== spec.note) {
        // Only on one that still waits: a note written over an approval that was used in between took the
        // mark of that use off it, and the ask passed again later.
        const noted = await storage.updatePendingApproval(pending.id,
            { arguments: { ...pending.arguments, note: spec.note }, updatedAt: new Date(now).toISOString() },
            { status: 'pending', arguments: pending.arguments });
        if (!noted && !last) return CHANGED;
        emitChange('organisms');
    }
    if (!id) {
        id = uuidv4();
        const at = new Date(now).toISOString();
        const summary = spec.summary.slice(0, 500);
        const record: PendingApprovalRecord = {
            id, organismId: spec.orgId, actor: spec.principal, action: spec.action,
            arguments: { kind: spec.kind, fingerprint, summary, ...spec.extraArguments, ...(spec.note ? { note: spec.note } : {}) },
            risk: 'high', approverRole: spec.approverRole, prompt: summary,
            status: 'pending', createdAt: at, updatedAt: at,
        };
        await storage.createPendingApproval(record);
        emitChange('organisms');
        spec.onFiled?.(id);
    }
    return {
        status: 403, code: spec.codes.required,
        message: spec.words.required(id),
        details: { approval_id: id, organism_id: spec.orgId, status: 'pending', decide_url: spec.decideUrl, retry: spec.retry ?? RETRY, ...spec.extraDetails },
    };
}
