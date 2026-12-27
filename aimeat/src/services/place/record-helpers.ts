/**
 * @file src/services/place/record-helpers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The organism/workspace helpers that need no config and no closure: the namespace write
 *   rule, the role ladder, the freshest-copy tie-break, the member-GHII normaliser and the fork
 *   collapse. Extracted from routes/organisms/shared.ts (now ./organism-gate.ts) by pure move on
 *   2026-08-11 when that file passed the 800-line limit; the bodies are byte-identical, and
 *   routes/organisms/shared.ts re-exports the public ones for the organism route groups.
 * @structure canWriteNamespaceRule · roleSatisfies · fresherRec · ownerGhiiOf · collapseKeyTo · reopenRefusalOf ·
 *   revertRecordToDraft · readOrganismConfig · readOrganismMetaValue · readOrganismMetaCopy · MetaCopyOptions
 * @usage import { fresherRec, ownerGhiiOf } from './record-helpers.js';
 * @version-history
 *   2026-12-27 — readOrganismMetaCopy takes `archived`: the copy that counted when the organism was archived,
 *     for an erasure, a departure and the team's gate (security review portion 80).
 *   2026-12-23 — revertRecordToDraft names the two records, for the content risk entry of the draft
 *     (security review portion 41).
 *   2026-12-11 — readOrganismMetaCopy takes `writers: 'owners'` for a record only an owner decides (the
 *     team record): an owner's copy under the owner's own account, then the organism's own, and with
 *     `legacyOldest` (a team) the oldest copy when neither exists, which the node wrote when the team
 *     was made. An admin's or an agent's copy never decides it (secaudit2026nov23, team copies; the
 *     change-prover run of 2026-12-11). The default rule is unchanged.
 *   2026-12-07 — readOrganismMetaCopy takes a copy the organism holds only when no current creator or
 *     admin has a copy: a departed admin's copy, moved there because it counted at the departure,
 *     outranked the managers who remain and decided the publish gate again.
 *   2026-12-06 — revertRecordToDraft reopens a record stored only under its bare key: it read the
 *     prefix `<record>.`, so the bare-key fallback it named never matched. It and the new
 *     reopenRefusalOf read the draft, `.latest` and the bare key by exact key (reopenSource)
 *     (wish-a-reopen-falls-back-to-the-bare-key-when-a-record-has-no-lat).
 *   2026-12-05 — readOrganismMetaValue counts a copy the organism holds itself (`organism:<id>`) as a
 *     manager's: the config and the manifest stay in force after the creator or admin who wrote them
 *     was erased or left (services/workspace/place-held.ts).
 *   2026-12-05 — readOrganismMetaCopy: the record of the copy that counts, which readOrganismMetaValue
 *     now reads its value from; a directory push changes an organism's groups on that copy's version.
 *   2026-11-04 — Moved unchanged from routes/organisms/record-helpers.ts with the organism gate
 *     (services/organism-gate.ts), which reads it (codebase analysis 2026-11-03, item D-f).
 *   2026-10-27 — readOrganismMetaValue: readOrganismConfig's rule for any organism-level meta record,
 *     which the gate policy's manifest read uses (secaudit2026oct26, organism-meta-first-store-order-copy).
 *   2026-10-25 — readOrganismConfig takes the newest copy of a current creator or admin of the
 *     organism on this node, not the first copy in storage order (secaudit2026oct22,
 *     readOrganismConfig:first-copy-any-owner).
 *   v1.1.0 — 2026-09-13 — revertRecordToDraft(): the body of shared.ts revertToDraft, moved unchanged
 *     (max-file-lines) when the UNDECLARED_SPACE refusal took that file past 800 lines. The closure
 *     in shared.ts keeps the refusal and calls this.
 *   v1.0.0 — 2026-08-11 — Extracted from shared.ts (max-file-lines); no behaviour change.
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { localAccountOf } from '../../utils/gaii.js';
import { isOrganismNamespace } from './own-namespace.js';

/**
 * Who may write in which namespace of a workspace: `meta.*` is the organism's own structure — its
 * manifest, its config, the roster of spaces — so only a creator or an admin may change it. Every
 * other namespace is content, and membership is enough.
 *
 * Module-level rather than a closure since 2026-08-11: the MCP workspace tools publish and revert
 * too, and they checked membership only. Any member's agent could publish over the manifest or the
 * config, and the config is where the gates are written.
 */
export function canWriteNamespaceRule(role: string, namespace: string): boolean {
  return namespace.startsWith('meta.') ? (role === 'creator' || role === 'admin') : true;
}

export function roleSatisfies(approverRole: string, membershipRole: string): boolean {
  if (approverRole === 'member') return true;                                  // any active member
  if (approverRole === 'admin') return membershipRole === 'creator' || membershipRole === 'admin';
  if (approverRole === 'owner') return membershipRole === 'creator';           // the organism owner
  return false;
}

/** Freshest of two records for the same key: higher version wins, then newer updatedAt. Guards workspace
 *  reads/writes against a key that has forked into duplicate-owner copies (a GHII + a legacy agent GAII). */
export function fresherRec(a: MemoryRecord | null | undefined, b: MemoryRecord): MemoryRecord {
  if (!a) return b;
  if (b.version !== a.version) return b.version > a.version ? b : a;
  return (b.updatedAt ?? '') >= (a.updatedAt ?? '') ? b : a;
}

/** The member GHII behind any identity: `agent#owner@node` → `owner@node`; a bare GHII is returned as-is.
 *  Workspace current-state records (.draft/.latest) are owned by this so a key never forks per-agent. */
export function ownerGhiiOf(identity: string): string {
  return identity.includes('#') ? identity.slice(identity.indexOf('#') + 1) : identity;
}

/**
 * What a reopen of one workspace record decides on: its open draft, and its published state, which is
 * `.latest` or, as the workspace read has it, the bare key when there is no `.latest` (a record written
 * without a suffix). One read by exact key across owners: the three keys and nothing else, so no other
 * record whose id begins with this one and no `.version.N` row is loaded. An archived row counts for
 * nothing, as in the bulk reads; the bin and an expired row are dropped by the read itself. Of a key
 * forked across owners the freshest copy counts.
 */
async function reopenSource(
  storage: Storage, organismId: string, ws: string | undefined, namespace: string, instance: string,
): Promise<{ base: string; draft: MemoryRecord | null; published: MemoryRecord | null }> {
    const wsRoot = ws ? `organism.${organismId}.w.${ws}` : `organism.${organismId}`;
    const base = `${wsRoot}.${namespace}.${instance}`;
    const rows = (await storage.getMemoryByKeysAnyOwner([base, `${base}.draft`, `${base}.latest`])).filter(r => !r.archived);
    const freshest = (key: string) => rows.filter(r => r.key === key).reduce<MemoryRecord | null>((best, r) => fresherRec(best, r), null);
    return { base, draft: freshest(`${base}.draft`), published: freshest(`${base}.latest`) ?? freshest(base) };
}

/**
 * Whether a reopen of this record can happen: null when it has a published state and no open draft,
 * else the refusal revertRecordToDraft gives. It reads what revertRecordToDraft reads, so the two
 * cannot disagree on a record.
 */
export async function reopenRefusalOf(
  storage: Storage, organismId: string, ws: string | undefined, namespace: string, instance: string,
): Promise<'DRAFT_EXISTS' | 'NO_LATEST' | null> {
    const { draft, published } = await reopenSource(storage, organismId, ws, namespace, instance);
    if (draft) return 'DRAFT_EXISTS';
    return published ? null : 'NO_LATEST';
}

// Reopen a published record for editing: copy organism.{id}.{ns}.{instance}.latest (or the bare key
// when there is no .latest) → .draft so the existing edit → publish flow applies. The published state
// stays live (and keeps serving readers) until the edited draft is re-published. Refuses to clobber an
// in-progress draft. `from` and `to` name the two records, which have the same words.
export async function revertRecordToDraft(
  storage: Storage, organismId: string, ws: string | undefined, namespace: string, instance: string, reverter: string,
): Promise<{ ok: true; from: { owner: string; key: string }; to: { owner: string; key: string } } | { ok: false; code: 'NO_LATEST' | 'DRAFT_EXISTS' }> {
    const { base, draft, published: latest } = await reopenSource(storage, organismId, ws, namespace, instance);
    if (draft) return { ok: false, code: 'DRAFT_EXISTS' };
    if (!latest) return { ok: false, code: 'NO_LATEST' };
    const now = new Date().toISOString();
    await storage.setMemory({
      key: `${base}.draft`, ownerGaii: reverter, value: latest.value,
      visibility: latest.visibility, tags: latest.tags ?? [], ttlHours: null,
      version: 1, createdAt: now, updatedAt: now,
    });
    return { ok: true, from: { owner: latest.ownerGaii, key: latest.key }, to: { owner: reverter, key: `${base}.draft` } };
}

/** Delete every copy of `key` NOT owned by `keepOwner` — collapses a forked key back to a single owner. */
export async function collapseKeyTo(storage: Storage, key: string, keepOwner: string): Promise<void> {
  const { items } = await storage.listAllMemory({ prefix: key, limit: 20 });
  await Promise.all(items
    .filter(r => r.key === key && r.ownerGaii !== keepOwner)
    .map(r => storage.deleteMemory(r.ownerGaii, r.key).catch(err => { logger.warn('collapseKeyTo: best-effort collapse', { error: String(err) }); })));
}

/**
 * The organism's runtime config record (organism.{id}.meta.config), which is where the gates live —
 * the publish gate among them. Absent means defaults.
 *
 * It is read across EVERY owner, not from the caller's own namespace, and that is the whole point:
 * the config normally belongs to the organism's creator, so a per-owner read returns nothing for
 * any other member. The MCP publish tool did a per-owner read, so for every member but the creator
 * the gate registered as absent and the publish went straight through — the human review step
 * bypassed by the door that needed it most.
 *
 * Moved here from ./shared.ts on 2026-09-14 (max-file-lines), unchanged.
 *
 * WHICH COPY COUNTS. Every creator or admin who sets a gate writes their own copy (memory is keyed by
 * the writer), so the key can be stored under several identities. The copy that counts is the newest
 * one whose writer is a creator or admin of the organism NOW, on this node. A plain member's copy, a
 * removed, banned or demoted admin's copy and another node's copy count for nothing. The order the
 * store returns the copies in plays no part: it put the copy whose owner id sorts first in charge,
 * whatever that person's role (secaudit2026oct22, readOrganismConfig:first-copy-any-owner).
 */
export async function readOrganismConfig(
    storage: Storage, organismId: string,
): Promise<Record<string, unknown> | null> {
    return readOrganismMetaValue(storage, organismId, 'meta.config');
}

/**
 * The value of one organism-level meta record (`organism.{id}.{rel}`) by the rule readOrganismConfig
 * describes: the newest copy whose writer is a creator or admin of the organism now. The gate policy
 * reads the organism manifest (`meta.manifest`) this way since secaudit2026oct26: a copy written by an
 * admin who was since demoted or removed decided it while it came first in store order.
 */
export async function readOrganismMetaValue(
    storage: Storage, organismId: string, rel: string,
): Promise<Record<string, unknown> | null> {
    return ((await readOrganismMetaCopy(storage, organismId, rel))?.value as Record<string, unknown> | undefined) ?? null;
}

/**
 * The record of the copy that counts, by readOrganismMetaValue's rule, with its writer and version;
 * null when no creator or admin has written one. A write that has no caller of its own (a directory
 * push applying an organism's setting) changes this copy on its version, so it never puts a copy in
 * charge that was not.
 */
export async function readOrganismMetaCopy(
    storage: Storage, organismId: string, rel: string, opts: MetaCopyOptions = {},
): Promise<MemoryRecord | null> {
    const live = await countingCopy(storage, organismId, rel, opts, 'exclude');
    return live || !opts.archived ? live : countingCopy(storage, organismId, rel, opts, 'only');
}

async function countingCopy(
    storage: Storage, organismId: string, rel: string, opts: MetaCopyOptions, archived: 'exclude' | 'only',
): Promise<MemoryRecord | null> {
    const key = `organism.${organismId}.${rel}`;
    const { items } = await storage.listAllMemory({ prefix: key, limit: ORGANISM_CONFIG_COPIES, archived });
    const owners: MemoryRecord[] = [];
    const admins: MemoryRecord[] = [];
    const held: MemoryRecord[] = [];
    const others: MemoryRecord[] = [];
    const roles = new Map<string, string | null>();
    for (const rec of items) {
        if (rec.key !== key) continue;
        // A copy the organism holds itself counts only when no current creator or admin has a copy:
        // it is held there when the creator or admin whose copy counted was erased, left or lost the
        // role (services/workspace/place-held.ts), and a removed admin's copy must not outrank the
        // managers who remain (secaudit2026oct22, readOrganismConfig:first-copy-any-owner).
        if (isOrganismNamespace(rec.ownerGaii, organismId)) { held.push(rec); continue; }
        const account = localAccountOf(rec.ownerGaii);
        if (!account) continue;
        if (!roles.has(account)) {
            const m = await storage.getMembership(organismId, account);
            roles.set(account, m && m.status === 'active' ? m.role : null);
        }
        const role = roles.get(account);
        // A record only an owner decides counts an owner's copy only under the owner's own account:
        // an agent of the owner held by the gate wrote its own copy and turned the gate off, the act
        // the gate holds for a lead (change-prover, 2026-12-11).
        const ownersOwn = opts.writers !== 'owners' || !rec.ownerGaii.includes('#');
        if (role === 'creator' && ownersOwn) owners.push(rec);
        else if (role === 'admin' || role === 'creator') admins.push(rec);
        else others.push(rec);
    }
    const newestFirst = (a: MemoryRecord, b: MemoryRecord): number => {
        const at = String(a.updatedAt);
        const bt = String(b.updatedAt);
        if (at !== bt) return at > bt ? -1 : 1;
        return a.ownerGaii < b.ownerGaii ? -1 : a.ownerGaii > b.ownerGaii ? 1 : 0;
    };
    if (opts.writers !== 'owners') {
        for (const rank of [[...owners, ...admins], held]) if (rank.length) return rank.sort(newestFirst)[0]!;
        return null;
    }
    // A record only an owner decides (the team record): an owner's own copy, then the organism's own
    // (secaudit2026nov23, services/team-record/record.ts:findRecord). An admin's copy never decides it: an
    // admin of an organism with no team record could write one and make another person an owner
    // (change-prover, 2026-12-11).
    for (const rank of [owners, held]) if (rank.length) return rank.sort(newestFirst)[0]!;
    // When the caller says the organism is of a kind that has such a record (a team) and no owner or
    // the organism holds one, every copy is held by someone who runs it no longer, a team written
    // before departures moved such copies to the organism (2026-12-05). Then the OLDEST copy counts,
    // the one the node wrote when the team was made: a copy stored later, by an admin, a member or an
    // agent, never outranks it, and the team is not lost (Jouni, 2026-12-11).
    const rest = [...admins, ...others];
    if (!opts.legacyOldest || !rest.length) return null;
    const made = (r: MemoryRecord): string => String(r.createdAt ?? r.updatedAt);
    return rest.sort((a, b) => (made(a) !== made(b) ? (made(a) < made(b) ? -1 : 1) : newestFirst(a, b)))[0]!;
}

/**
 * Whose copy of an organism-level meta record counts. `managers` (the default): a creator's or an
 * admin's, newest first, then the organism's own. `owners`: a record that only an owner of the
 * organism may decide, such as the team record, which names who becomes an owner when they accept:
 * an owner's copy under their own account (never an agent's), then the organism's own.
 * `legacyOldest`, with `owners`: the organism is of a kind that has such a record, so when neither
 * exists the oldest copy counts (see readOrganismMetaCopy).
 * `archived`: when no live copy counts, the archived one that does, by the same rule. Archiving an organism
 * archives its records too, and the default reads none of them.
 */
export interface MetaCopyOptions { writers?: 'managers' | 'owners'; legacyOldest?: boolean; archived?: boolean }

/** How many copies of an organism's meta.config are read: one per creator, admin or their agent. */
const ORGANISM_CONFIG_COPIES = 100;
