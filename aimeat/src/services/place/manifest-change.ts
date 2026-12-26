/**
 * @file src/services/place/manifest-change.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an agent's change of an organism's or a workspace's manifest does, for the person
 *   who approves it, and the digest that binds the approval to exactly that change.
 *
 *   An agent's structure change waits for a person where the agent policy says so
 *   (services/place/agent-policy.ts). The approval used to carry one fixed sentence ("change the AI
 *   rules of this workspace") and a fingerprint of the manifest's `policy` alone, so the person saw
 *   nothing of what they approved, and the approval passed any manifest the same agent sent with the
 *   same AI rules. Now the fingerprint takes `valueDigest` of the whole value after the change, and the
 *   approval stores `describeManifestChange`: the spaces, the objectives and the AI rules added,
 *   removed or changed, by name, and the other fields that changed. `manifestChangeSummary` is the
 *   approval's one line, which every member of the organism lists, so it names what kind of thing
 *   changes and never a name: the names are in the stored change, which the inbox shows only to a
 *   reader who may read the workspace (services/organism/operations/approval-context.ts).
 * @structure ManifestChange · ObjectiveRef · valueDigest · describeManifestChange · manifestChangeSummary ·
 *   isManifestChange
 * @usage
 *   const change = describeManifestChange(before, after);
 *   parts = { key, after: valueDigest(after) }; summary = manifestChangeSummary(change, 'workspace');
 * @version-history
 *   v1.1.0 — 2026-12-24 — describeManifestChange names the spaces whose record schema changes.
 *   v1.0.0 — 2026-12-12 — Initial (wish-hyv-ksynt-pyynt-n-ytt-muutoksen-ja-kelpaa-vain-siihen).
 */
import { createHash } from 'node:crypto';
import { stableStringify } from '../../utils/stable-json.js';

/** Entries named per list; a longer list says how many more there are. */
const NAMES_MAX = 20;
/** The longest label stored for one entry. */
const LABEL_MAX = 160;

/** An objective as the approver reads it: its statement and the names of its figures. */
export interface ObjectiveRef { id: string; label: string; kpis?: string[] }

export interface ManifestChange {
    /** The manifest's name, when it changes. */
    name?: { before: string | null; after: string | null };
    /** Spaces (objectTypes) by name. */
    spaces: { added: string[]; removed: string[]; changed: string[] };
    objectives: { added: ObjectiveRef[]; removed: ObjectiveRef[]; changed: ObjectiveRef[] };
    /** The AI rules that change: level, always_ask, rules, or another policy field by its name. */
    policy: string[];
    /** Other top-level fields whose value changes. */
    other: string[];
    /** Entries left out of the lists above because a list was longer than NAMES_MAX. */
    more: number;
}

/** A digest of a value, the same whatever order its object keys were stored in. */
export function valueDigest(value: unknown): string {
    return createHash('sha256').update(stableStringify(value ?? null)).digest('hex').slice(0, 40);
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object' && !Array.isArray(x)) as Record<string, unknown>[] : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const cut = (s: string): string => (s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1)}…` : s);
const same = (a: unknown, b: unknown): boolean => stableStringify(a ?? null) === stableStringify(b ?? null);

/** Entries of two lists matched by `idOf`: added, removed, and present in both with another value. */
function diffBy<T>(before: Record<string, unknown>[], after: Record<string, unknown>[], idOf: (e: Record<string, unknown>) => string | null, ref: (e: Record<string, unknown>, id: string) => T) {
    const index = (l: Record<string, unknown>[]) => {
        const m = new Map<string, Record<string, unknown>>();
        l.forEach((e, i) => m.set(idOf(e) ?? `#${i}`, e));
        return m;
    };
    const a = index(before);
    const b = index(after);
    const added: T[] = [];
    const removed: T[] = [];
    const changed: T[] = [];
    for (const [id, e] of b) {
        if (!a.has(id)) added.push(ref(e, id));
        else if (!same(a.get(id), e)) changed.push(ref(e, id));
    }
    for (const [id, e] of a) if (!b.has(id)) removed.push(ref(e, id));
    return { added, removed, changed };
}

const POLICY_WORDS: Record<string, string> = { agentAutonomy: 'level', alwaysGate: 'always_ask', agentRules: 'rules' };
/** Fields the node sets on every write, which no caller changes. */
const NODE_FIELDS = new Set(['id']);
/** Fields described in their own lists. */
const DESCRIBED = new Set(['name', 'objectTypes', 'objectives', 'policy']);

/**
 * What a manifest change does: before is the stored manifest, after the one that would be written.
 * `schemaNamespaces` are the spaces whose record schema changes with it: each counts as a changed
 * space, unless the same change adds it.
 */
export function describeManifestChange(before: unknown, after: unknown, schemaNamespaces: string[] = []): ManifestChange {
    const a = obj(before);
    const b = obj(after);
    const spaceId = (e: Record<string, unknown>) => str(e.namespace) ?? str(e.name);
    const spaces = diffBy(list(a.objectTypes), list(b.objectTypes), spaceId, (e, id) => cut(str(e.name) ?? id));
    for (const ns of schemaNamespaces) {
        const label = cut(str(list(b.objectTypes).find(e => spaceId(e) === ns)?.name) ?? ns);
        if (!spaces.added.includes(label) && !spaces.changed.includes(label)) spaces.changed.push(label);
    }
    const objectiveRef = (e: Record<string, unknown>, id: string): ObjectiveRef => {
        const kpis = list(e.kpis).map(k => str(k.name)).filter((x): x is string => !!x).map(cut);
        return { id: cut(id), label: cut(str(e.statement) ?? id), ...(kpis.length ? { kpis: kpis.slice(0, NAMES_MAX) } : {}) };
    };
    const objectives = diffBy(list(a.objectives), list(b.objectives), e => str(e.id), objectiveRef);
    const pa = obj(a.policy);
    const pb = obj(b.policy);
    const policy = [...new Set([...Object.keys(pa), ...Object.keys(pb)])]
        .filter(k => !same(pa[k], pb[k])).map(k => POLICY_WORDS[k] ?? k).sort();
    const other = [...new Set([...Object.keys(a), ...Object.keys(b)])]
        .filter(k => !DESCRIBED.has(k) && !NODE_FIELDS.has(k) && !same(a[k], b[k])).sort();
    let more = 0;
    const cap = <T>(l: T[]): T[] => { if (l.length > NAMES_MAX) more += l.length - NAMES_MAX; return l.slice(0, NAMES_MAX); };
    const nameBefore = str(a.name);
    const nameAfter = str(b.name);
    return {
        ...(nameBefore !== nameAfter ? { name: { before: nameBefore, after: nameAfter } } : {}),
        spaces: { added: cap(spaces.added), removed: cap(spaces.removed), changed: cap(spaces.changed) },
        objectives: { added: cap(objectives.added), removed: cap(objectives.removed), changed: cap(objectives.changed) },
        policy, other: cap(other), more,
    };
}

/** True when the value has the shape describeManifestChange gives: an approval filed before it has none. */
export function isManifestChange(v: unknown): v is ManifestChange {
    const c = obj(v);
    return !!c.spaces && !!c.objectives && Array.isArray(c.policy) && Array.isArray(c.other);
}

/**
 * The approval's one line: what kind of thing the change does to the place, with counts and no names.
 * Every member of the organism lists it, also one who may not read the workspace.
 */
export function manifestChangeSummary(change: ManifestChange, place: 'workspace' | 'organism'): string {
    const parts: string[] = [];
    const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
    const lists: Array<[keyof ManifestChange['spaces'], string]> = [['added', 'adds'], ['removed', 'removes'], ['changed', 'changes']];
    for (const [k, verb] of lists) {
        const things = [
            change.spaces[k].length ? count(change.spaces[k].length, 'space', 'spaces') : '',
            change.objectives[k].length ? count(change.objectives[k].length, 'objective', 'objectives') : '',
        ].filter(Boolean);
        if (things.length) parts.push(`${verb} ${things.join(' and ')}`);
    }
    if (change.policy.length) parts.push('changes the AI rules');
    if (change.name) parts.push('renames it');
    if (change.other.length) parts.push(`changes ${change.other.length === 1 ? 'one setting' : `${change.other.length} settings`}`);
    const where = place === 'workspace' ? 'this workspace' : 'this organism';
    return parts.length ? `change ${where}: ${parts.join(', ')}` : `change ${where}: no difference to the stored structure`;
}
