/**
 * @file src/services/schedule/node-sources.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a scheduled `ai` job reads from this node beside its memory records: the list each
 *   `input_sources` id names (source-ids.ts), as text for the prompt.
 *
 *   READ AS AN AI, NEVER AS THE PERSON. The answer goes to a model with nobody present, so every list
 *   is read as an unattended run (the reader of ai-jobs/starter.ts unattendedReader): what the AI
 *   permission of an organism or a label keeps from an outside model, and what is held for its content
 *   risk marks, stay out whoever made the schedule. An agent's, an app's or an ecosystem app's schedule
 *   also reads as itself, and the prompt carries only what both reads show: the maker's own reach decides
 *   too, and an agent with a local model or an app, which reads as a person, does not open the outside model.
 *
 *   LATE IS THE FINANCE RULE. An invoice becomes `overdue` when somebody reads it (applyOverdue), so the
 *   source reads every unpaid invoice past its date and applies that rule to each.
 *
 *   A LIST HAS A CEILING and says when it was cut, so the model never presents a part as the whole.
 * @structure readNodeSource(deps, id, by) · teamWaitingText · lateInvoicesText
 * @usage const text = await readNodeSource({ storage, config }, 'team_waiting', { actor, owner });
 * @version-history
 *   v1.0.2 — 2026-12-30 — The day and the days late are the seller's calendar day (finance/business-day.ts). They
 *     were the UTC day, one too few between midnight and 02:00 or 03:00 in Finland.
 *   v1.0.1 — 2026-12-27 — The team list passes the rules for the model also when an agent or an app made the
 *     schedule, and an approval's words pass them too.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { callerFromAuth, type CallerContext } from '../caller-context.js';
import { memoryTarget } from '../classification/labels.js';
import { readerFor } from '../classification/reader.js';
import { addDays, businessDay, dayReader, utcToday } from '../finance/business-day.js';
import { applyOverdue } from '../finance/invoice-service.js';
import { teamWaitingForCaller } from '../team/for-caller.js';
import type { ScheduleActor } from './actor.js';
import type { NodeSourceId } from '../../data/schedule-node-sources.js';

type Deps = { storage: Storage; config: AimeatConfig };
export type SourceReader = { actor: Extract<ScheduleActor, { ok: true }>; owner: string };

/** The most rows of one list a prompt gets. */
const MAX_ROWS = 100;
/** The most past-due invoices read, to say how many there are in all. */
const MAX_INVOICES = 1000;
const DAY = 86_400_000;

/** The owner's data read by an AI with nobody present: the reader the rules for an outside model are asked as. */
function unattendedCaller(deps: Deps, owner: string): CallerContext {
    return callerFromAuth({ sub: owner, owner: localAccountName(owner), roles: ['operator'], scopes: [] }, deps.config.nodeId, deps.storage);
}

/** The maker of the schedule, or null when it is the owner, whose schedule reads as unattended only. */
function makerCaller(deps: Deps, { actor, owner }: SourceReader): CallerContext | null {
    if (actor.isOwner) return null;
    return callerFromAuth({
        sub: actor.principal, owner: localAccountName(owner), roles: [...actor.roles], scopes: [...actor.scopes],
    }, deps.config.nodeId, deps.storage);
}

type Waiting = Extract<Awaited<ReturnType<typeof teamWaitingForCaller>>, { ok: true }>;

async function waitingAs(deps: Deps, caller: CallerContext): Promise<Waiting> {
    const got = await teamWaitingForCaller(deps, caller);
    if (!got.ok) throw new Error(got.message);
    return got;
}

/**
 * The approvals whose words may go to the model. An approval is no record with a label of its own, so the
 * content it is about is asked: the document it names, else its workspace, else its organism.
 */
async function approvalsForModel(deps: Deps, model: CallerContext, approvals: Waiting['approvals']): Promise<Waiting['approvals']> {
    const about = await Promise.all(approvals.map(async (a) => {
        const args = (await deps.storage.getPendingApproval(a.id))?.arguments ?? {};
        const part = (name: string) => (typeof args[name] === 'string' && args[name] ? args[name] : null);
        const place = `organism.${a.organism_id}.${part('ws') ? `w.${part('ws')}.` : ''}`;
        const doc = part('namespace') && part('instance') ? `${part('namespace')}.${part('instance')}` : 'meta.approvals';
        return { approval: a, target: memoryTarget('', place + doc) };
    }));
    return (await readerFor(deps, model.auth).show(about, (x) => x.target)).map((x) => x.approval);
}

/** Rows as JSON, with the count of the whole and a line when some were left out. */
function listText(rows: readonly unknown[], total = rows.length): string {
    if (!total) return '(nothing)';
    const shown = rows.slice(0, MAX_ROWS);
    const cut = shown.length < total ? `\n(${total - shown.length} more are left out; say that the list is longer.)` : '';
    return `${JSON.stringify(shown, null, 1)}${cut}`;
}

/** What waits for the person in their teams: open matters, approvals, and what a lead decides. */
async function teamWaitingText(deps: Deps, by: SourceReader): Promise<string> {
    const model = unattendedCaller(deps, by.owner);
    const maker = makerCaller(deps, by);
    const [got, own] = await Promise.all([waitingAs(deps, model), maker ? waitingAs(deps, maker) : null]);
    const idOf = (r: { organism_id: string; id: string }) => `${r.organism_id}/${r.id}`;
    const needOf = (r: Waiting['to_decide'][number]) => `${r.organism_id}/${r.kind}/${r.needs}`;
    const items = own ? new Map(own.items.map((i) => [idOf(i), i])) : null;
    const approvals = own ? new Set(own.approvals.map(idOf)) : null;
    const decide = own ? new Map(own.to_decide.map((d) => [needOf(d), d])) : null;
    // The words come from the read the model's rules decided: what they protect is replaced there.
    const rows = [
        ...got.items.filter((i) => !items || items.has(idOf(i))).map((i) => (items?.get(idOf(i))!.held ? { ...i, title: i.id, detail: '' } : i)).map((i) => ({ team: i.team, kind: i.kind, title: i.title, ...(i.detail ? { detail: i.detail } : {}), ...(i.by ? { from: i.by } : {}) })),
        ...(await approvalsForModel(deps, model, got.approvals.filter((a) => !approvals || approvals.has(idOf(a))))).map((a) => ({ team: a.team, kind: 'approval', title: a.prompt || a.action })),
        ...got.to_decide.filter((d) => !decide || decide.has(needOf(d))).map((d) => (decide && decide.get(needOf(d))!.first !== d.first ? { ...d, first: '' } : d)).map((d) => ({ team: d.team, kind: d.kind, needs: d.needs, count: d.count, oldest: d.first, since: d.at })),
    ];
    return listText(rows);
}

/** The person's invoices whose due date has passed, the longest overdue first. */
async function lateInvoicesText(deps: Deps, by: SourceReader): Promise<string> {
    const { storage } = deps;
    const now = new Date().toISOString();
    const dayOf = await dayReader(storage, by.owner);
    const late = [];
    // A seller east of UTC may be in the next day already, so one day more is read and the finance rule decides.
    // An invoice whose whole sum was credited asks nobody to pay; the finance rule says which (applyOverdue).
    for (const inv of await storage.listInvoicesPastDue(by.owner, addDays(utcToday(), 1), { limit: MAX_INVOICES })) {
        const read = await applyOverdue(storage, inv);
        if (read.status === 'overdue') late.push({ ...read, today: dayOf(read.seller, now) });
    }
    const today = late[0]?.today ?? await businessDay(storage, by.owner);
    return `Today is ${today}.\n${listText(late.map((inv) => ({
        number: inv.invoiceNumber, customer: inv.buyer.name, total: (inv.totalGrossMinor / 100).toFixed(2), currency: inv.currency,
        due: inv.dueDate, days_late: inv.dueDate ? Math.round((Date.parse(inv.today) - Date.parse(inv.dueDate)) / DAY) : null,
        ...(inv.referenceNumber ? { reference: inv.referenceNumber } : {}),
    })))}`;
}

const READERS: Record<NodeSourceId, (deps: Deps, by: SourceReader) => Promise<string>> = {
    team_waiting: teamWaitingText,
    late_invoices: lateInvoicesText,
};

/** The list `id` names, as the prompt carries it. The caller has asked the permission (source-ids.ts). */
export function readNodeSource(deps: Deps, id: NodeSourceId, by: SourceReader): Promise<string> {
    return READERS[id](deps, by);
}
