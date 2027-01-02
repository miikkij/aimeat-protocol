/**
 * @file src/services/memory/record-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ordinary read of one stored memory record by another reader: who may read it,
 *   decided on the stored record's visibility by the shared guard (services/access-guard.ts
 *   authorizeRead), whether an organism's record may leave the organism to this reader
 *   (services/classification/group-shares-classification.ts), and then what the classification reader shows of it
 *   (presentMemory).
 *
 *   WHY THIS FILE EXISTS. The decision was written inline in GET /v1/memory/:gaii/:key
 *   (routes/memory/public-read.ts). The knowledge package export read every record its manifest named
 *   from the manifest owner's namespace and handed it out on the manifest line's word, so an agent that
 *   wrote a public manifest in its owner's namespace naming a private key exported that record, to
 *   anybody (secaudit2026nov26 F7). Both now ask this function, so a record leaves a package export
 *   only when the memory read would hand it to the same reader.
 *
 *   The route keeps what is the route's: the soft miss, the own-extension address, the hidden tool
 *   manifest, and the response shapes. Each refusal here names the answer the route gives.
 * @structure MemoryRecordReader · RecordReadDecision · readStoredRecord(deps, reader, stored)
 * @usage
 *   const d = await readStoredRecord({ storage, config }, { auth: req.auth, accessorGaii, hasReadWord }, stored);
 *   if (d.ok) send(d.record); else if (d.refusal === 'miss') miss(); …
 * @version-history
 *   2027-01-02 — With the consent layer off the guard still decides, so a record is read by whom its
 *     visibility names; it answered 'miss' to all of them, the owner of the agent that wrote it included.
 *   2026-12-28 — An organism's members read on a closed account's public and members records under the
 *     organism's keys (security review portion 85, B-4).
 *   2026-12-27 — A record decided against, and a closed account's public and members records, answer 'miss'
 *     (known/withheld.ts; consumer accounts phase 5). So does the public memory of an extension kept from
 *     the public, except to the reader `withheldOpen` admits.
 *   2026-12-26 — The picture and the statistics of an agent the node hides answer 'miss' (consumer accounts phase 3).
 *   v1.1.0 — 2026-12-11 — A reader the guard refuses gets 'miss', the answer of a missing record, on
 *     every branch: CONSENT_DENIED and NOT_ORGANISM_MEMBER told a stranger that a private record exists
 *     under a known key. The guard now decides before the memory:read word, so a session without the
 *     word learns nothing either (f-2026-11-26-public-memory-read-private-record-existence).
 *   v1.0.0 — 2026-11-28 — Extracted from routes/memory/public-read.ts (secaudit2026nov26 F7).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { authorizeRead } from '../access-guard.js';
import { withoutHiddenAgents } from '../known/agent-records.js';
import { decisionKeepsFrom, keptFromReader, recordTarget } from '../known/withheld.js';
import { presentMemory } from '../classification/present-memory.js';
import { readerFor } from '../classification/reader.js';
import { shareCarriesKey } from '../classification/group-shares-classification.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { isForeignPrincipal } from '../../utils/gaii.js';
import { isOrganismVisibilityWord } from '../../utils/visibility-words.js';
import { organismVisibilityAdmits } from '../place/visibility.js';

/** The reader of a record, in the terms the read takes. */
export interface MemoryRecordReader {
    /** The verified token, or none for nobody signed in. */
    auth: Parameters<typeof readerFor>[1] | undefined;
    /** The reader's resolved identity (resolveIdentity), or 'anonymous'. */
    accessorGaii: string;
    /** Whether the session holds memory:read, which a record that is not public asks of a signed-in reader. */
    hasReadWord: () => boolean;
    /**
     * Whether this reader goes on reading the public memory of an extension kept from the public
     * (services/extension/withheld.ts withheldMemoryOpenTo). Asked only for such a record. Left out: no.
     */
    withheldOpen?: (memoryOwner: string) => Promise<boolean>;
}

/** The answer, and for a refusal the answer the memory route gives for it. */
export type RecordReadDecision =
    | { ok: true; record: MemoryRecord }
    /** Answered as absent: the record exists only to readers who may read it. */
    | { ok: false; refusal: 'miss' }
    /** 403: a signed-in reader the guard admits, without memory:read. */
    | { ok: false; refusal: 'read_word' }
    /** 403 CLASSIFIED: an organism's record whose label keeps it inside the organism. */
    | { ok: false; refusal: 'kept_inside'; via: string; label?: string; reason?: string };

/** May `reader` read `stored`, and what of it is shown? */
export async function readStoredRecord(
    deps: { storage: Storage; config: AimeatConfig },
    reader: MemoryRecordReader,
    stored: MemoryRecord,
): Promise<RecordReadDecision> {
    const { storage, config } = deps;
    const { auth, accessorGaii } = reader;
    const isAnonymousReader = !auth?.sub || isAnonymousPrincipal(auth);
    const key = stored.key;
    /** An organism's record goes to a reader outside that organism only when its label lets it leave. */
    const keptInside = async (via: string): Promise<RecordReadDecision | null> => {
        const carried = await shareCarriesKey({ storage, config }, stored.ownerGaii, key, accessorGaii);
        return carried.carries ? null : { ok: false, refusal: 'kept_inside', via, label: carried.label, reason: carried.reason };
    };

    // A record a moderator decided against is read by its owner's account and the operator only.
    const asker = isAnonymousReader ? null : { principal: accessorGaii, auth };
    if (await decisionKeepsFrom(storage, recordTarget(stored), stored.ownerGaii, asker)) return { ok: false, refusal: 'miss' };
    // While the owner's account is closed, nobody reads a public or members record as the public does.
    // What the owner opened to this one reader (a share, a consent by name) still opens it, and an
    // extension's public memory stays open to the account that installed it and to its buyers.
    const withheld = ['public', 'members'].includes(stored.visibility) && await keptFromReader(storage, stored.ownerGaii, null, asker);
    const buyerReads = withheld && stored.visibility === 'public' && stored.ownerGaii.startsWith('ext:')
        && await reader.withheldOpen?.(stored.ownerGaii) === true;
    // An organism's record stays with its members (services/access-guard.ts), by the rule of a record that is
    // visible to that organism: the reader and the account that wrote it are both active members.
    const organismId = withheld ? /^organism\.([^.]+)\./.exec(key)?.[1] : undefined;
    const memberReads = !!organismId && !isAnonymousReader && await organismVisibilityAdmits(
        storage, `organism:${organismId}`, { identity: accessorGaii, federated: isForeignPrincipal(auth) }, stored.ownerGaii);
    const visibility = withheld && !buyerReads && !memberReads ? 'private' : stored.visibility;

    // WHO MAY READ IT is decided first, on the stored record's visibility; the classification reader
    // runs below, only for a reader admitted here, so an outsider leaves no classification audit row
    // in the owner's log (TARGET-082 review).
    if (visibility === 'public') {
        // What the node keeps in public about an unlisted agent it hides (services/known/agent-records.ts).
        if ((await withoutHiddenAgents(storage, config, [stored], asker)).length === 0) return { ok: false, refusal: 'miss' };
        // Shared guard: audits the public read when the consent layer is enabled. Not asked for the reader
        // admitted above: the guard knows the record as withheld and would audit a refusal that was none.
        if (!buyerReads) await authorizeRead(storage, config, { ownerGaii: stored.ownerGaii, accessorGaii, resourceKey: key, visibility: 'public', action: 'read' });
        // Public visibility is the holder's word about their copy; an organism's record still leaves
        // the organism only when its classification lets it (TARGET-082 review, item 1).
        const kept = await keptInside('as a public record');
        if (kept) return kept;
    } else if (visibility === 'members') {
        // Members data: any authenticated user of this node, never the anonymous-mode shared identity
        // (global optionalAuth injects a truthy auth with anonymous: true for unauthenticated visitors).
        if (!auth || isAnonymousPrincipal(auth)) return { ok: false, refusal: 'miss' };
        // A visitor signed in on another node is not an account of this node (services/audience.ts
        // isNodeAccount): the guard admits it only through a share or a consent. The guard decides
        // before the read word, so a reader the guard refuses learns nothing about the record.
        const decision = await authorizeRead(storage, config, {
            ownerGaii: stored.ownerGaii, accessorGaii, resourceKey: key, visibility: 'members',
            accessorFederated: isForeignPrincipal(auth), action: 'read',
        });
        if (!decision.allowed) return { ok: false, refusal: 'miss' };
        if (!reader.hasReadWord()) return { ok: false, refusal: 'read_word' };
        // Every signed-in account of the node is not every member of the organism (item 1).
        const kept = await keptInside('to every account of this node');
        if (kept) return kept;
    } else if (isOrganismVisibilityWord(stored.visibility)) {
        // One organism's active members and their admitted agents (services/audience.ts, through the
        // shared guard). Anonymous gets what it gets for a members record: a miss.
        if (isAnonymousReader) return { ok: false, refusal: 'miss' };
        const decision = await authorizeRead(storage, config, {
            ownerGaii: stored.ownerGaii, accessorGaii, resourceKey: key, visibility: stored.visibility,
            accessorFederated: isForeignPrincipal(auth), action: 'read',
        });
        // A reader outside the organism gets the answer of a missing record: a refusal that named the
        // organism told a stranger the record exists (f-2026-11-26-public-memory-read-private-record-existence).
        if (!decision.allowed) return { ok: false, refusal: 'miss' };
        if (!reader.hasReadWord()) return { ok: false, refusal: 'read_word' };
        // A record under another organism's key space still leaves that organism only as its label allows.
        const kept = await keptInside('to the members of an organism');
        if (kept) return kept;
    } else {
        // A closed account's record is opened by a share or a consent only while the consent layer is on,
        // as a closed account's file is (routes/storage-files.ts).
        if (visibility !== stored.visibility && !config.consentEnabled) return { ok: false, refusal: 'miss' };
        // The shared guard decides and audits the attempt. A 'workspace' record names its workspace
        // and the accessor's sub and owner, so a workspace member is recognised; group membership and
        // consent grants are keyed under the resolved identity (accessorGaii).
        const decision = await authorizeRead(storage, config, {
            ownerGaii: stored.ownerGaii, accessorGaii, resourceKey: key, visibility,
            groupId: stored.groupId, workspaceRef: stored.workspaceRef,
            accessorSub: auth?.sub, accessorOwner: auth?.owner as string | undefined, action: 'read',
        });
        // A reader the guard refuses gets the answer of a missing record, byte for byte: 403 for a
        // record that exists and 404 for one that does not told anybody which keys an account holds
        // (f-2026-11-26-public-memory-read-private-record-existence). The guard's audit row keeps the reason.
        if (!decision.allowed) return { ok: false, refusal: 'miss' };
        if (!isAnonymousReader && !reader.hasReadWord()) return { ok: false, refusal: 'read_word' };
        // A key-space share hands an organism's record to a reader outside the organism only when its
        // classification lets it leave (services/classification/group-shares-classification.ts).
        if (decision.reason === 'group_share') {
            const kept = await keptInside('through the share');
            if (kept) return kept;
        }
    }

    // The one presentation of a memory value (classification + credential mask). A record this
    // reader may not see answers exactly as an absent one.
    const record = await presentMemory(readerFor({ storage, config }, auth), stored);
    return record ? { ok: true, record } : { ok: false, refusal: 'miss' };
}
