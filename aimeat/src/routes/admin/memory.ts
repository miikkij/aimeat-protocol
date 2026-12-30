/**
 * @file src/routes/admin/memory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Admin sub-router for memory: the operator's read across every owner's records, and
 *   the two writes that go with it.
 *
 *   WHY THIS IS A SEARCH AND NOT A LIST. Every other admin surface enumerates a set a person can read
 *   through — 57 boards, 143 agents, 61 owners. Memory has 140 records in a fresh install and a
 *   ceiling of 100 000 per account on aimeat.io, in no meaningful order. Fifty rows of keys answers
 *   no question anybody arrives with, so the primary door here is `GET .../memory/search`, which runs
 *   the node-wide FTS primitive the librarian already uses and nothing on the admin side did.
 *
 *   WHAT A LISTING OWES. These are other people's records. `visibility` alone does not say who can
 *   read one: `group` and `workspace` name an audience the row carries and the word does not, and a
 *   per-key origin list narrows any of the six further. So the reads here project the audience and
 *   the provenance, never the value — the value is fetched for the one record somebody opens.
 *
 *   WHAT A READ LEAVES BEHIND. The search, the one-record read, the delete and the restore each
 *   reach another person's entry, so each writes the operator-access trail before it answers
 *   (services/operator-record/access-audit.ts): a usage row naming the account inspected, and a line on
 *   that account's feed. The listing and the bin carry no values and write none.
 *
 *   CUSTOMER DUE DILIGENCE (services/kyc/staff-view.ts). The records of other people's organisms are a number
 *   here (`kyc_records`), never a record, a key or part of a total; the operator's own cards stay in every read.
 * @structure adminMemoryRouter · search · list · one record · delete · restore
 * @usage mounted by server-bootstrap/routes-loader.ts
 * @version-history
 *   2026-12-30 — The search, the list, the bin and the one-record read leave out the customer due diligence
 *     records of other people's organisms and give their number (security review portion 98).
 *   2026-12-28 — The delete is operatorDeleteRecord (services/memory-bin/operator-delete.ts), which
 *     DELETE /v1/memory/:key?owner= calls too; the answers are unchanged (security review portion 85, H-4).
 *   2026-12-28 — The one-record read asks memoryForStaff (services/handover/staff-read.ts), which the content
 *     review of a report asks too; the answers are unchanged (security review portion 85, A-2).
 *   2026-12-27 — A delete of somebody's record takes a reason and is kept as a decision, which a restore withdraws (consumer accounts phase 5).
 *   2026-12-26 — A query parameter given twice, or a number that is none, answers 400 with its name
 *     (security review, decision U3-9).
 *   v2.6.0 — 2026-12-08 — A read of a key of an app's own space (`app:<appId>`), one by key or a search
 *     hit, writes `space.operator_read` in that app's audit log, which its owner sees.
 *   v2.5.1 — 2026-12-06 — The refusal of another person's handover topic says "until they give it to a
 *     team" in plain words.
 *   v2.5.0 — 2026-12-05 — The one-record read refuses another person's handover topic, and the search
 *     leaves it out (services/handover/contract.ts isTopicRecord): a draft is the person's alone until
 *     they hand it over (NextGen 2026-12, feature 18).
 *   v2.4.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2). The delete and the restore hand the bin service rolesWithOperator(), so the operator's agent gets the same override as the operator in person.
 *   v2.3.0 — 2026-09-29 — The search and the one-record read present values through presentMemories
 *     (classification reader + credential mask, TARGET-082).
 *   v2.2.0 — 2026-09-24 — SECURITY (audit A8-2): the search, the one-record read, the delete and the
 *     restore write the operator-access trail through recordOperatorAccess(), the usage row the
 *     usage and compliance doors already write and a line on the inspected owner's feed. The four
 *     doors that reach another owner's private entry recorded nothing at all.
 *   v2.1.1 — 2026-09-24 — The operator's restore hands the service the operator's roles, as the delete
 *     does, and answers the service's own status: restore asks the organism namespace rule and the
 *     append-only guard now (A6-12), and without the roles the override was not an override.
 *   v2.1.0 — 2026-09-16 — The record read and the search excerpt show a credential record redacted:
 *     the operator saw another owner's Stripe key ciphertext, or a legacy key in plain text.
 *   v2.0.0 — 2026-09-12 — The page rebuilt around the question. GET /search (node-wide FTS with an
 *     excerpt cut from the hit's own value); the listing reads the value-free META projection and
 *     carries every field including the audience, archived rows and one owner's bin; GET one record
 *     with its value and kept versions; DELETE routes through the bin SERVICE with ownerOverride, so
 *     the operator is recorded as the deleter and the answer says how long it can be taken back;
 *     POST /restore takes it back. The listing no longer sends values: it was sending every value on
 *     the page to show a size the row already stores.
 *   v1.0.0 — 2026-03-16 — Initial implementation: list + delete endpoints
 */
import { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, ArchiveFilter } from '../../storage/interface.js';
import type { MemoryMetaRow } from '../../storage/repositories/memory.repository.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { numberQuery, singleQuery, wholeQuery } from '../../middleware/single-query.js';
import { resolveIdentity, ownerGhiiOf } from '../../utils/gaii.js';
import { restoreMemoryRecord } from '../../services/memory-bin/bin.js';
import { operatorDeleteRecord } from '../../services/memory-bin/operator-delete.js';
import { liftDecision } from '../../services/moderation/decision.js';
import { presentMemories } from '../../services/classification/present-memory.js';
import { readerFor } from '../../services/classification/reader.js';
import { recordOperatorAccess, type OperatorAccess } from '../../services/operator-record/access-audit.js';
import { rolesWithOperator } from '../../services/operator/override.js';
import { memoryForStaff, othersTopic } from '../../services/handover/staff-read.js';
import { kycForStaff, type KycForStaff } from '../../services/kyc/staff-view.js';
import { isKycKey } from '../../services/kyc/store.js';
import { callerOf } from '../../middleware/caller.js';
import { isAppSpaceOwner } from '../../utils/app-id.js';
import { noteOperatorSpaceRead } from '../../services/app-space/audit.js';

/** How much of a value is scanned for the search excerpt. A megabyte value is legal; reading all of
 *  it to highlight one word is not worth the wall clock, and the hit is ranked by the index anyway. */
const EXCERPT_SCAN_LIMIT = 64 * 1024;
/** Characters either side of the matched term. */
const EXCERPT_SPAN = 90;

/** Every setting a record's audience can be, widest reach last. The page offered four of these six,
 *  so a record readable by every member of the node could not be singled out at all. */
const VISIBILITIES = ['private', 'owner', 'group', 'workspace', 'members', 'public'] as const;

/** The archive filter a caller asked for, or the default. Anything else is treated as the default
 *  rather than refused: it is a view switch, and a typo should show the live set, not an error. */
function archiveFilter(raw: unknown): ArchiveFilter {
  return raw === 'include' || raw === 'only' ? raw : 'exclude';
}

/**
 * The stretch of the value where the query matched, so a hit says WHY it is a hit.
 *
 * The FTS primitive ranks and returns records, not snippets, and the record it returns already
 * carries its value — so this is cut here rather than asked of the database a second time. Null when
 * the term is not found as a literal substring, which is ordinary: the index stems and tokenises, so
 * a hit on "operators" can rank for "operator" with no exact run of characters to point at.
 */
function excerpt(value: unknown, query: string): { before: string; hit: string; after: string } | null {
    const term = (query.match(/[\p{L}\p{N}_]+/u) ?? [])[0];
    if (!term) return null;
    const text = (typeof value === 'string' ? value : JSON.stringify(value) ?? '').slice(0, EXCERPT_SCAN_LIMIT);
    const at = text.toLowerCase().indexOf(term.toLowerCase());
    if (at < 0) return null;
    const from = Math.max(0, at - EXCERPT_SPAN);
    const to = Math.min(text.length, at + term.length + EXCERPT_SPAN);
    return {
        before: (from > 0 ? '…' : '') + text.slice(from, at),
        hit: text.slice(at, at + term.length),
        after: text.slice(at + term.length, to) + (to < text.length ? '…' : ''),
    };
}

/** One row as the page reads it. Never the value: that is the single-record door's job. */
function metaOut(m: MemoryMetaRow) {
    return {
        key: m.key,
        owner_gaii: m.ownerGaii,
        visibility: m.visibility,
        // Who that visibility actually means, when the record names someone.
        group_id: m.groupId ?? null,
        workspace_ref: m.workspaceRef ?? null,
        allowed_origins: m.allowedOrigins ?? null,
        // Absent means UNSTATED. The page says so rather than implying a person wrote it.
        ai_provenance_id: m.aiProvenanceId ?? null,
        tags: m.tags,
        version: m.version,
        byte_size: m.byteSize,
        ttl_hours: m.ttlHours ?? null,
        flag_count: m.flagCount,
        archived: !!m.archived,
        created_at: m.createdAt,
        updated_at: m.updatedAt,
    };
}

/** How many customer cards the operator is not shown; no field when there are none. */
async function kycNumbers(kyc: KycForStaff) {
    const left = await kyc.leftOut();
    return left.customer_cards ? { kyc_records: left } : {};
}

export function adminMemoryRouter(
    config: AimeatConfig,
    storage: Storage,
): Router {
    const router = Router();
    const operator = [requireAuth(), requireOperator(storage)] as const;

    /** Write the trail for one reach into somebody's entries, before the door answers. */
    const trail = (req: Express.Request, what: Pick<OperatorAccess, 'ownerOf' | 'action' | 'key' | 'count'>) => {
        const actorGaii = resolveIdentity(req.auth!, config.nodeId);
        return recordOperatorAccess(storage, config, { operatorGhii: ownerGhiiOf(actorGaii), actorGaii, ...what });
    };

    // GET /v1/admin/memory/search — what is WRITTEN in memory, across every owner.
    //
    // BEFORE `/v1/admin/memory/:owner/:key`, and that is deliberate even though the two cannot
    // collide today (one segment against two): the next person to add a route here should see the
    // ordering rule stated rather than rediscover it. `storage.searchText` takes an optional owner
    // list and the docs say to omit it to search everyone — this is the caller that does.
    router.get('/v1/admin/memory/search', ...operator, singleQuery(config.nodeId, 'q', 'owner', 'prefix', 'visibility'), numberQuery(config.nodeId, 'max_flags'), async (req, res) => {
        const q = (req.query.q as string | undefined)?.trim();
        if (!q) {
            res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'A search needs something to search for: pass ?q='));
            return;
        }
        const owner = req.query.owner as string | undefined;
        const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 200);
        const maxFlagsRaw = req.query.max_flags;
        const kyc = await kycForStaff({ storage, config }, callerOf(req, config.nodeId, storage));

        const found = await storage.searchText(q, {
            ownerGaiis: owner ? [owner] : undefined,
            keyPrefix: (req.query.prefix as string) || undefined,
            visibility: (req.query.visibility as string) || undefined,
            maxFlags: maxFlagsRaw ? wholeQuery(maxFlagsRaw, 0) : undefined,
            archived: archiveFilter(req.query.archived),
            leaveOutKeys: kyc.leaveOut,
            limit,
        });
        // The one presentation of memory values (classification reader + credential mask, TARGET-082).
        const scoreOf = new Map(found.map(h => [`${h.record.ownerGaii}\u0000${h.record.key}`, h.score]));
        // Another person's handover topic is theirs alone until they hand it over: the search shows no excerpt of one.
        const mine = resolveIdentity(req.auth!, config.nodeId);
        const searchable = found.filter(h => !othersTopic(mine, h.record));
        const hits = (await presentMemories(readerFor({ storage, config }, req.auth), searchable.map(h => h.record)))
            .map(record => ({ record, score: scoreOf.get(`${record.ownerGaii}\u0000${record.key}`) ?? 0 }));

        // Every hit carries an excerpt of its value, so every owner a hit belongs to has had part of
        // an entry read. One line each, with how many of theirs the search showed.
        const shownPerOwner = new Map<string, number>();
        for (const h of hits) {
            const who = ownerGhiiOf(h.record.ownerGaii);
            shownPerOwner.set(who, (shownPerOwner.get(who) ?? 0) + 1);
        }
        await Promise.all([...shownPerOwner].map(([ownerOf, count]) => trail(req, { ownerOf, action: 'search', count })));
        // A hit in an app's own space: one entry in that app's audit log per app the search showed.
        const spaceHits = new Map<string, string>();
        for (const h of hits) if (isAppSpaceOwner(h.record.ownerGaii)) spaceHits.set(h.record.ownerGaii, h.record.key);
        for (const [owner, key] of spaceHits) await noteOperatorSpaceRead(storage, owner, mine, key);

        res.json(success(config.nodeId, {
            query: q,
            items: hits.map(h => ({
                ...metaOut({
                    key: h.record.key,
                    ownerGaii: h.record.ownerGaii,
                    visibility: h.record.visibility,
                    tags: h.record.tags,
                    version: h.record.version,
                    flagCount: h.record.flagCount ?? 0,
                    byteSize: 0,
                    ttlHours: h.record.ttlHours,
                    createdAt: h.record.createdAt,
                    updatedAt: h.record.updatedAt,
                    groupId: h.record.groupId ?? null,
                    workspaceRef: h.record.workspaceRef ?? null,
                    allowedOrigins: h.record.allowedOrigins ?? null,
                    aiProvenanceId: h.record.aiProvenanceId ?? null,
                    archived: !!h.record.archived,
                }),
                // searchText returns whole records, so the size is measured here rather than read
                // from the row's own byteSize — the one place in this router that does.
                byte_size: Buffer.byteLength(typeof h.record.value === 'string' ? h.record.value : JSON.stringify(h.record.value) ?? '', 'utf8'),
                score: h.score,
                excerpt: excerpt(h.record.value, q),
            })),
            limit,
            ...await kycNumbers(kyc),
        }));
    });

    // GET /v1/admin/memory — the listing, for when the question is "what is under this owner / prefix
    // / audience" rather than "where does this word appear". Value-free: it used to send every value
    // on the page, and a value may be a megabyte.
    router.get('/v1/admin/memory', ...operator, singleQuery(config.nodeId, 'owner', 'prefix', 'visibility'), async (req, res) => {
        const owner = req.query.owner as string | undefined;
        const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 200);
        const offset = Math.max(parseInt(req.query.offset as string) || 0, 0);
        const kyc = await kycForStaff({ storage, config }, callerOf(req, config.nodeId, storage));

        // The bin is its own read, here as in storage: every other memory read hides deleted rows on
        // purpose, through one filter that appends `deletedAt IS NULL` on every branch, and teaching
        // that filter to sometimes show them would put the whole invariant one boolean from failing.
        // So this calls the method that names `deletedAt` itself — across every owner, because the
        // question an operator has after a delete is "where did it go", not "whose was it".
        if (req.query.bin === '1' || req.query.bin === 'true') {
            const graceMs = config.memoryDeleteGraceDays * 86_400_000;
            const binned = await storage.listAllDeletedMemory({
                ownerPrefix: owner || undefined,
                prefix: (req.query.prefix as string) || undefined,
                leaveOutKeys: kyc.leaveOut,
                limit,
                offset,
            });
            res.json(success(config.nodeId, {
                items: binned.items.map(r => ({
                    key: r.key,
                    owner_gaii: r.ownerGaii,
                    visibility: r.visibility,
                    byte_size: Buffer.byteLength(typeof r.value === 'string' ? r.value : JSON.stringify(r.value) ?? '', 'utf8'),
                    deleted_at: r.deletedAt ?? null,
                    deleted_by: r.deletedBy ?? null,
                    // What a person needs after a delete is not the date it went but how long is left.
                    restorable_until: graceMs > 0 && r.deletedAt
                        ? new Date(new Date(r.deletedAt).getTime() + graceMs).toISOString()
                        : null,
                })),
                total: binned.total,
                limit,
                offset,
                grace_days: config.memoryDeleteGraceDays,
                bin: true,
            }));
            return;
        }

        const base = {
            prefix: (req.query.prefix as string) || undefined,
            ownerPrefix: owner || undefined,
            archived: archiveFilter(req.query.archived),
            leaveOutKeys: kyc.leaveOut,
        };
        const result = await storage.listAllMemoryMeta({
            ...base,
            visibility: (req.query.visibility as string) || undefined,
            newestFirst: req.query.oldest !== '1',
            limit,
            offset,
        });

        // ?counts=1 — the audience breakdown for the SAME filter, counted here rather than tallied
        // from the page in front of you. Counting the rows on screen and printing them beside a
        // node-wide total is how a screen comes to say "35 private" about a store holding thousands.
        // Six windowed reads, each one COUNT the database already runs for `total`.
        let counts: Record<string, number> | undefined;
        if (req.query.counts === '1' || req.query.counts === 'true') {
            const pairs = await Promise.all(VISIBILITIES.map(async v =>
                [v, (await storage.listAllMemoryMeta({ ...base, visibility: v, limit: 1 })).total] as const));
            counts = Object.fromEntries(pairs);
            counts.archived = (await storage.listAllMemoryMeta({ ...base, archived: 'only', limit: 1 })).total;
            // How many records narrow their own reach further with a web-origin list of their own.
            // Node-wide by construction — the primitive written for the operator's CORS page takes
            // no filter — so it is reported beside the breakdown rather than inside it.
            counts.with_origins = await storage.countMemoryWithOrigins();
        }

        res.json(success(config.nodeId, {
            items: result.items.map(metaOut),
            total: result.total,
            limit,
            offset,
            ...(counts ? { counts } : {}),
            // Once per listing: the number does not follow the page.
            ...(offset === 0 ? await kycNumbers(kyc) : {}),
            // The ceiling the owner filter is read against, so the page never hardcodes it.
            max_keys_per_principal: config.memoryMaxKeysPerAgent,
            grace_days: config.memoryDeleteGraceDays,
        }));
    });

    // GET /v1/admin/memory/:owner/:key — one record, whole: its value, and the earlier values when
    // the key is trackable. This is the only door here that loads a value, which is why it takes one
    // key rather than a page of them.
    router.get('/v1/admin/memory/:owner/:key', ...operator, async (req, res) => {
        const ownerGaii = req.params.owner as string;
        const key = req.params.key as string;

        // Asked before the read, so the answer does not say whether the record exists.
        if (isKycKey(key) && !(await kycForStaff({ storage, config }, callerOf(req, config.nodeId, storage))).shows(ownerGaii, key)) {
            res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'This is a customer due diligence record of an organism. Only the people who do its due diligence read it; an operator sees how many customer cards there are, on GET /v1/admin/memory, and the cards by status and risk on GET /v1/admin/kyc.'));
            return;
        }

        // The one presentation of a memory value to an operator or a moderator (services/handover/staff-read.ts):
        // another person's handover topic is not opened, and the operator reads the counts on GET /v1/admin/handover.
        const stored = await storage.getMemory(ownerGaii, key);
        const rec = stored ? await memoryForStaff({ storage, config }, req.auth!, stored) : null;
        if (rec === 'topic') {
            res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'This is a person\'s handover topic. It is theirs alone until they give it to a team; an operator sees how many topics wait, on GET /v1/admin/handover, and never the topic itself.'));
            return;
        }
        if (!rec) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Memory key not found: ${ownerGaii}/${key}`));
            return;
        }
        // A key of an app's own space: the read goes in the app's audit log, which its owner sees
        // (services/app-space/audit.ts), as the app space routes write it.
        await noteOperatorSpaceRead(storage, rec.ownerGaii, resolveIdentity(req.auth!, config.nodeId), rec.key);

        // Kept versions exist only for a trackable key; asking for the others answers an empty list
        // either way, so the flag decides rather than a second round trip.
        const history = rec.trackable
            ? (await storage.listMemoryHistory(ownerGaii, key, { limit: 50 })).map(v => ({
                version: v.version,
                recorded_at: v.recordedAt,
                actor: v.actor ?? null,
                event: v.event ?? null,
                byte_size: Buffer.byteLength(typeof v.value === 'string' ? v.value : JSON.stringify(v.value) ?? '', 'utf8'),
            }))
            : [];

        await trail(req, { ownerOf: rec.ownerGaii, action: 'read', key: rec.key });

        res.json(success(config.nodeId, {
            key: rec.key,
            owner_gaii: rec.ownerGaii,
            value: rec.value,
            visibility: rec.visibility,
            group_id: rec.groupId ?? null,
            workspace_ref: rec.workspaceRef ?? null,
            allowed_origins: rec.allowedOrigins ?? null,
            ai_provenance_id: rec.aiProvenanceId ?? null,
            tags: rec.tags,
            version: rec.version,
            trackable: !!rec.trackable,
            byte_size: Buffer.byteLength(typeof rec.value === 'string' ? rec.value : JSON.stringify(rec.value) ?? '', 'utf8'),
            ttl_hours: rec.ttlHours ?? null,
            flag_count: rec.flagCount ?? 0,
            archived: !!rec.archived,
            archived_at: rec.archivedAt ?? null,
            archived_by: rec.archivedBy ?? null,
            archived_root: rec.archivedRoot ?? null,
            created_at: rec.createdAt,
            updated_at: rec.updatedAt,
            history,
        }));
    });

    // DELETE /v1/admin/memory/:owner/:key — into the bin, under the operator's name.
    //
    // Through the SERVICE, not `storage.deleteMemory`. The service is the one implementation so this
    // route and the three tool surfaces cannot drift apart on who may remove what, and it takes
    // `ownerOverride` for exactly this case: an operator naming somebody else's namespace. Reaching
    // past it lost two things — nobody was recorded as the deleter, which is the field that answers
    // "who do I ask where this went", and the answer carried no date, so the screen could say it was
    // deleted but not that it could be taken back, or until when.
    router.delete('/v1/admin/memory/:owner/:key', ...operator, async (req, res) => {
        const ownerGaii = req.params.owner as string;
        // On a node where a moderator's act is a decision (moderation.binding_decisions), it needs a reason,
        // and it is kept with the reports: the owner is told, and does not restore the record.
        const reason = (req.body as { reason?: unknown } | undefined)?.reason ?? req.query.reason;
        const out = await operatorDeleteRecord({ storage, config }, req.auth!, {
            caller: resolveIdentity(req.auth!, config.nodeId),
            ownerName: req.auth!.owner,
            key: req.params.key as string,
            ownerOverride: ownerGaii,
            // The operator's override skips the organism membership check, which is what this door
            // has always meant. The append-only guard still holds: "never erased" is not a rule an
            // operator is above, and this door never claimed it was. rolesWithOperator() puts
            // 'operator' in the list for the operator's agent too, as requireOperator admitted it.
            roles: await rolesWithOperator(storage, req.auth),
        }, reason);
        if (!out.ok) {
            res.status(out.status ?? 404).json(error(config.nodeId, out.code, out.message));
            return;
        }
        res.json(success(config.nodeId, {
            deleted: true,
            owner_gaii: out.ownerGaii,
            key: out.key,
            restorable_until: out.restorableUntil,
            grace_days: out.graceDays,
        }, out.restorableUntil
            ? [{ description: 'Changed your mind — put it back', method: 'POST', url: `/v1/admin/memory/${encodeURIComponent(out.ownerGaii)}/${encodeURIComponent(out.key)}/restore` }]
            : []));
    });

    // POST /v1/admin/memory/:owner/:key/restore — out of the bin, whole, while the window lasts.
    router.post('/v1/admin/memory/:owner/:key/restore', ...operator, async (req, res) => {
        const ownerGaii = req.params.owner as string;
        const out = await restoreMemoryRecord({ storage, config }, {
            caller: resolveIdentity(req.auth!, config.nodeId),
            ownerName: req.auth!.owner,
            key: req.params.key as string,
            ownerOverride: ownerGaii,
            // As the delete above: the operator's override skips the organism membership check,
            // and the append-only guard still holds, now that restore asks both (A6-12).
            roles: await rolesWithOperator(storage, req.auth),
        });
        if (!out.ok) {
            res.status(out.status ?? 404).json(error(config.nodeId, out.code, out.message));
            return;
        }
        await trail(req, { ownerOf: out.ownerGaii, action: 'restore', key: out.key });
        if (config.bindingDecisions) await liftDecision({ storage, config }, req.auth!, { type: 'memory', id: `${out.ownerGaii}::${out.key}` });
        res.json(success(config.nodeId, { restored: true, owner_gaii: out.ownerGaii, key: out.key }));
    });

    return router;
}
