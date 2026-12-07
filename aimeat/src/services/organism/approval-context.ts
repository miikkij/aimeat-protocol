/**
 * @file src/services/organism/approval-context.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person reads before approving a publish or a draft write in a workspace. An
 *   approval used to carry one line of the node's words ("publish shared.notes.doc-x"), which named
 *   a key and not a document, so a person approved without knowing what. This module reads, when the
 *   approval inbox is listed, what the approval is about: the workspace's name, the space, each
 *   item's title, whether it is published for the first time or changed, how many lines changed and
 *   which sections or fields, and the requester's own note to the approver (stored on the approval
 *   when it was filed).
 *
 *   The description is read at listing time, never stored: the approver sees the draft as it is now.
 *   It is given only to a reader who may read the workspace (canReadWorkspace) and whom the organism
 *   rule lets read the item's draft, so the inbox tells a member no more of a workspace than the
 *   workspace itself does.
 * @structure ApprovalTarget · ApprovalContext · approvalTargetOf · describeApprovals · lineChange ·
 *   sectionChange · fieldChange · cleanApprovalNote · APPROVAL_NOTE_MAX
 * @usage
 *   const approvals = await describeApprovals({ storage, config }, { ...caller, sub }, organism, listed);
 *   const n = cleanApprovalNote(req.body?.note); if (!n.ok) → 400 INVALID_INPUT n.message
 * @version-history
 *   v1.0.0 — 2026-12-07 — Initial (wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, PendingApprovalRecord, MemoryRecord, OrganismRecord } from '../../storage/interface.js';
import { findWorkspaceRecord } from '../workspace/write.js';
import { canReadWorkspace } from '../workspace/access.js';
import { readWorkspaceMetaRecord } from '../workspace/meta-read.js';
import { entryTitle } from '../structure/overview.js';
import { checkOrganismNamespaceAccess, type OrganismAccessCaller } from './namespace-access.js';
import { AGENT_POLICY_ACTION_PREFIX } from './agent-policy.js';

interface Deps { storage: Storage; config: AimeatConfig }

/** The longest note a requester leaves the approver. */
export const APPROVAL_NOTE_MAX = 500;
/** Items described per approval; a batch names how many more it holds. */
const ITEMS_SHOWN = 5;
/** Approvals described per listing; the rest are listed as they are. */
const DESCRIBED_MAX = 50;
/** Section headings and field names named per item. */
const NAMES_SHOWN = 8;

/** What an approval is about in a workspace: the place and the items, as filed. */
export interface ApprovalTarget {
    ws: string;
    /** The space's namespace, when the approval named it. */
    namespace?: string;
    /** The item ids, when the approval named them. */
    ids?: string[];
    /** The item's memory key without its role suffix, when the approval named only that. */
    key?: string;
}

export interface ApprovalItemContext {
    id: string;
    title: string;
    /** new: never published · changed: a published version exists · no_draft: nothing waits to publish. */
    state: 'new' | 'changed' | 'no_draft';
    /** The published record's version, when one exists. */
    published_version: number | null;
    lines_added?: number;
    lines_removed?: number;
    /** Document sections whose text is new or changed, by heading. */
    sections_changed?: string[];
    sections_removed?: string[];
    /** Record fields whose value is new, changed or gone. */
    fields_changed?: string[];
}

export interface ApprovalContext {
    /** publish: the draft becomes the published version · write: a draft is written. */
    act: 'publish' | 'write';
    workspace: { id: string; name: string };
    space: { name: string; namespace: string; mode: 'document' | 'records' };
    items: ApprovalItemContext[];
    /** Items the approval holds beyond those described. */
    more: number;
}

/** Validate a requester's note: absent, or text up to APPROVAL_NOTE_MAX characters. */
export function cleanApprovalNote(raw: unknown): { ok: true; note?: string } | { ok: false; message: string } {
    if (raw === undefined || raw === null || raw === '') return { ok: true };
    if (typeof raw !== 'string') return { ok: false, message: 'note must be text' };
    // Control characters other than a line break are dropped: the note is shown as text to a person.
    // eslint-disable-next-line no-control-regex
    const note = raw.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').trim();
    if (note.length > APPROVAL_NOTE_MAX) return { ok: false, message: `note is at most ${APPROVAL_NOTE_MAX} characters (${note.length} given)` };
    return note ? { ok: true, note } : { ok: true };
}

const asString = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** The act an approval waits on, when it is a publish or a draft write in a workspace. */
function actOf(a: PendingApprovalRecord): 'publish' | 'write' | null {
    if (a.action === 'publish') return 'publish';
    if (a.action === `${AGENT_POLICY_ACTION_PREFIX}publish`) return 'publish';
    if (a.action === `${AGENT_POLICY_ACTION_PREFIX}write`) return 'write';
    return null;
}

/**
 * What a publish or draft-write approval is about, read from its arguments: the publish review gate
 * stores { namespace, instance, ws } (routes/organisms/gates.ts), the agent policy stores
 * { ws, target } (services/organism/agent-policy.ts). Null for any other approval, and for one filed
 * before the target was stored.
 */
export function approvalTargetOf(a: PendingApprovalRecord): ApprovalTarget | null {
    if (!actOf(a)) return null;
    const args = (a.arguments ?? {}) as Record<string, unknown>;
    const ws = asString(args.ws);
    if (!ws) return null;
    if (a.action === 'publish') {
        const namespace = asString(args.namespace);
        const instance = asString(args.instance);
        return namespace && instance ? { ws, namespace, ids: [instance] } : null;
    }
    const t = args.target as { key?: unknown; namespace?: unknown; ids?: unknown } | undefined;
    if (!t || typeof t !== 'object') return null;
    const ids = Array.isArray(t.ids) ? t.ids.filter((x): x is string => typeof x === 'string' && !!x) : undefined;
    return { ws, ...(asString(t.key) ? { key: t.key as string } : {}), ...(asString(t.namespace) ? { namespace: t.namespace as string } : {}), ...(ids?.length ? { ids } : {}) };
}

/** The text of a document value: its markdown, or its HTML page. */
function textOf(value: unknown): string | null {
    if (typeof value === 'string') return value;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const v = value as Record<string, unknown>;
    if (typeof v.markdown === 'string') return v.markdown;
    if (typeof v.html === 'string') return v.html;
    return null;
}

/** Lines added and removed between two texts, compared as sets of lines (blank lines not counted). */
export function lineChange(before: string, after: string): { added: number; removed: number } {
    const count = (s: string) => {
        const m = new Map<string, number>();
        for (const line of s.split('\n')) {
            const k = line.trimEnd();
            if (k.trim()) m.set(k, (m.get(k) ?? 0) + 1);
        }
        return m;
    };
    const a = count(before);
    const b = count(after);
    let added = 0;
    let removed = 0;
    for (const [k, n] of b) added += Math.max(0, n - (a.get(k) ?? 0));
    for (const [k, n] of a) removed += Math.max(0, n - (b.get(k) ?? 0));
    return { added, removed };
}

/** A markdown text as heading → its body; text before the first heading is under ''. Fenced code is body. */
function sectionsOf(md: string): Map<string, string> {
    const out = new Map<string, string>();
    let heading = '';
    let body: string[] = [];
    let fenced = false;
    const flush = () => { out.set(heading, `${out.get(heading) ?? ''}${body.join('\n')}`); body = []; };
    for (const line of md.split('\n')) {
        if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
        const h = fenced ? null : /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
        if (h) { flush(); heading = h[1]; continue; }
        body.push(line.trimEnd());
    }
    flush();
    return out;
}

/** The headings whose section is new or changed, and the headings gone, between two markdown texts. */
export function sectionChange(before: string, after: string): { changed: string[]; removed: string[] } {
    const a = sectionsOf(before);
    const b = sectionsOf(after);
    const norm = (s: string | undefined) => (s ?? '').trim();
    const changed = [...b.keys()].filter(h => h && (!a.has(h) || norm(a.get(h)) !== norm(b.get(h))));
    const removed = [...a.keys()].filter(h => h && !b.has(h));
    return { changed, removed };
}

/**
 * The top-level fields of a record whose value is new, changed or gone, in alphabetical order (a
 * stored record's key order differs between the backends). Fields starting with _ are the node's.
 */
export function fieldChange(before: unknown, after: unknown): string[] {
    const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
    const a = obj(before);
    const b = obj(after);
    return [...new Set([...Object.keys(a), ...Object.keys(b)])]
        .filter(k => !k.startsWith('_') && stableJson(a[k]) !== stableJson(b[k]))
        .sort();
}

/** JSON with object keys in order, so a value compares equal whatever order its keys were stored in. */
function stableJson(v: unknown): string {
    if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
    if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map(k => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
    return JSON.stringify(v) ?? 'undefined';
}

interface SpaceOf { name: string; namespace: string; mode: 'document' | 'records' }

/** The workspace's name and declared spaces, read once per workspace in one listing. */
async function placeOf(deps: Deps, orgId: string, ws: string): Promise<{ name: string; spaces: SpaceOf[] } | null> {
    const rec = await readWorkspaceMetaRecord(deps.storage, orgId, ws, 'meta.manifest', deps.config.nodeId);
    const m = rec?.value as { name?: unknown; objectTypes?: Array<{ name?: unknown; namespace?: unknown; mode?: unknown; kind?: unknown }> } | undefined;
    if (!m) return null;
    const spaces = (m.objectTypes ?? [])
        .filter(o => typeof o.name === 'string' && typeof o.namespace === 'string')
        .map(o => ({ name: o.name as string, namespace: o.namespace as string, mode: (o.mode === 'document' || (!o.mode && o.kind === 'document') ? 'document' : 'records') as SpaceOf['mode'] }));
    return { name: typeof m.name === 'string' && m.name ? m.name : ws, spaces };
}

/** One item as the approver reads it: its title, and what publishing its draft changes. */
function itemOf(id: string, mode: SpaceOf['mode'], act: 'publish' | 'write', draft: MemoryRecord | null, latest: MemoryRecord | null): ApprovalItemContext {
    const current = draft ?? latest;
    const base: ApprovalItemContext = {
        id, title: current ? entryTitle(current.value, id) : id,
        state: act === 'publish' && !draft ? 'no_draft' : latest ? 'changed' : 'new',
        published_version: latest?.version ?? null,
    };
    // A draft write is described by its place and title: what it will write is in the call, not here.
    if (act !== 'publish' || !draft) return base;
    if (mode === 'records') {
        const fields = fieldChange(latest?.value, draft.value);
        return { ...base, fields_changed: fields.slice(0, NAMES_SHOWN) };
    }
    const after = textOf(draft.value) ?? '';
    const before = latest ? textOf(latest.value) ?? '' : '';
    const lines = lineChange(before, after);
    const out: ApprovalItemContext = { ...base, lines_added: lines.added, lines_removed: lines.removed };
    if (latest) {
        const s = sectionChange(before, after);
        out.sections_changed = s.changed.slice(0, NAMES_SHOWN);
        out.sections_removed = s.removed.slice(0, NAMES_SHOWN);
    }
    return out;
}

/**
 * The approvals as listed, each pending publish or draft write in a workspace with `context`: what it
 * is about, read now. A reader the organism rule does not let read the item's draft gets the approval
 * as it was stored, without `context`.
 */
export async function describeApprovals(
    deps: Deps, caller: OrganismAccessCaller & { sub: string }, organism: OrganismRecord, approvals: PendingApprovalRecord[],
): Promise<Array<PendingApprovalRecord & { context?: ApprovalContext }>> {
    const orgId = organism.id;
    // The workspace read gate every surface asks (services/workspace/access.ts), once per workspace:
    // a member who may not read a workspace's content is not told its titles by the inbox either.
    const readable = new Map<string, Promise<boolean>>();
    const mayRead = (ws: string) => {
        if (!readable.has(ws)) readable.set(ws, canReadWorkspace(deps.storage, deps.config, organism, caller.sub, caller.owner, caller.principal, ws));
        return readable.get(ws)!;
    };
    const places = new Map<string, Promise<{ name: string; spaces: SpaceOf[] } | null>>();
    let described = 0;
    const out: Array<PendingApprovalRecord & { context?: ApprovalContext }> = [];
    for (const a of approvals) {
        const act = actOf(a);
        const target = a.status === 'pending' && act ? approvalTargetOf(a) : null;
        if (!target || !act || described >= DESCRIBED_MAX) { out.push(a); continue; }
        described++;
        if (!(await mayRead(target.ws))) { out.push(a); continue; }
        if (!places.has(target.ws)) places.set(target.ws, placeOf(deps, orgId, target.ws));
        const place = await places.get(target.ws)!;
        if (!place) { out.push(a); continue; }
        const root = `organism.${orgId}.w.${target.ws}.`;
        let space: SpaceOf | undefined;
        let ids = target.ids ?? [];
        if (target.namespace) space = place.spaces.find(s => s.namespace === target.namespace || s.name === target.namespace);
        else if (target.key?.startsWith(root)) {
            // The longest declared namespace the key continues, and the id is the rest: a namespace and
            // an id may both hold a dot (public/views/profile/organisms/workspace-open-doc.js reads it so).
            space = place.spaces.filter(s => target.key!.startsWith(`${root}${s.namespace}.`)).sort((x, y) => y.namespace.length - x.namespace.length)[0];
            if (space) ids = [target.key.slice(`${root}${space.namespace}.`.length)];
        }
        if (!space || !ids.length) { out.push(a); continue; }
        // The reader sees what the workspace shows them: the item's draft key under the organism rule.
        const refused = await checkOrganismNamespaceAccess(deps, caller, `${root}${space.namespace}.${ids[0]}.draft`, 'read');
        if (refused) { out.push(a); continue; }
        const items: ApprovalItemContext[] = [];
        for (const id of ids.slice(0, ITEMS_SHOWN)) {
            const base = `${root}${space.namespace}.${id}`;
            const [draft, latest] = await Promise.all([findWorkspaceRecord(deps.storage, `${base}.draft`), findWorkspaceRecord(deps.storage, `${base}.latest`)]);
            items.push(itemOf(id, space.mode, act, draft, latest));
        }
        out.push({ ...a, context: { act, workspace: { id: target.ws, name: place.name }, space, items, more: Math.max(0, ids.length - ITEMS_SHOWN) } });
    }
    return out;
}
