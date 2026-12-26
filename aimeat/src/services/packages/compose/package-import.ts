/**
 * @file services/packages/compose/package-import.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Taking a parsed package into this node as the caller's own: the quota, the name
 *   conflict, and the record that lands.
 *
 *   TWO ROADS, ONE LANDING. A ZIP a person uploads and a package pulled from a peer differ in how
 *   the bytes arrived and in what was proven about them; they do not differ in what is written. This
 *   is that landing, so the pull cannot drift into a second set of ceilings.
 *
 *   OWNERSHIP IS THE IMPORTER'S, AND THAT IS DELIBERATE. The package registers under this owner's
 *   name, its components run on this node, and this owner answers for them. The publishing author's
 *   GHII travels as provenance on `upstream` and authorizes nothing. The ZIP road has always
 *   collapsed ownership this way.
 *
 *   AND IT LANDS PRIVATE. An imported package is installable by whoever imported it and invisible to
 *   everyone else until they choose otherwise. A package can carry an extension that runs code and
 *   an app that gets an address, so arriving world-visible is not a default anybody should get by
 *   omission.
 * @structure PackageImportInput · importParsedPackage(deps, caller, input)
 * @usage
 *   import { importParsedPackage } from './package-import.js';
 *   const out = await importParsedPackage({ storage, config }, caller, { parsed, via: 'zip' });
 * @version-history
 *   2026-12-26 — An extension keeps an ODPS address its stored version or a verified export has (package-validate.ts).
 *   2026-12-26 — Refused while the operator has packages turned off
 *     (services/feature-switch/switch.ts; security review portion U8).
 *   2026-12-25 — An imported or pulled package is stored only while the account it is for stands, 410
 *     ACCOUNT_GONE (services/account/late-write.ts; security review portion 60).
 *   2026-12-21 — The count and the total size are checkCeilings, the ceilings create asks: an import or
 *     a pull whose components total more than packageMaxSizeMb is refused 413 SIZE_EXCEEDED before any
 *     write, and listed among the problems on a dry run (security review portion 29, coherence C1).
 *   v1.4.0 — 2026-12-03 — A ZIP import runs the content checks the install runs (package-validate.ts)
 *     before the conflict, the quota and any write, and is refused 400 PACKAGE_INVALID with `problems`;
 *     `dryRun` writes nothing and lists every problem and refusal. A pull is not checked here
 *     (aimeat-apps RELEASE.md V1).
 *   v1.3.0 — 2026-12-03 — The ZIP's catalogue (manifest.yaml `catalog`) is kept in the manifest record,
 *     so an import and a pull keep what the Apps view shows (catalogue/package-catalog.ts).
 *   v1.2.1 — 2026-12-03 — The author quota is asked only for a new group: a new version of the
 *     author's own group passes at the ceiling, as POST /versions does (aimeat-apps RELEASE.md Q1).
 *   v1.2.0 — 2026-10-31 — upstreamFromZip lands a known peer's attestation without the metadata
 *     signature as unverified (no verifiedAt, no pinned key) instead of verified; the import itself
 *     still goes through (decision Jouni 2026-10-31; secaudit 2026-10-31 inv-26).
 *   v1.1.1 — 2026-10-27 — upstreamFromZip also checks the signed component metadata where the source
 *     signs it (verifyComponentMetadata); a mismatch is INVALID, as a component digest is (secaudit2026oct26).
 *   v1.1.0 — 2026-09-28 — The imported record keeps the ZIP's `expects` instead of an empty manifest.
 *   v1.0.1 — 2026-09-12 — The author GHII is resolved from the node instead of falling back to the
 *     caller's `sub`. wish-identity-gate-sees-resolveghii.
 *   v1.0.0 — 2026-09-05 — Extraction out of routes/packages.ts POST /v1/packages/import, so the
 *     federation pull writes through the same door. One behaviour change: the version string goes
 *     through nextPackageVersion, so two imports in the same minute get -2 instead of colliding on
 *     UNIQUE(packageGroupId, version) and answering 409 for a reason nobody could act on.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import { featureOff } from '../../feature-switch/switch.js';
import type { Storage, PackageRecord, UpstreamRef } from '../../../storage/interface.js';
import type { ParsedPackage } from './package-zip.js';
import type { PeerInfo } from '../../federation.js';
import { verifyAttestation, verifyComponentDigests, verifyComponentMetadata, type AttestationDoc } from '../peer/internal/package-attestation.js';
import { resolveGhii } from '../../../utils/ghii-resolver.js';
import {
    normalizeComponents, nextPackageVersion, checkAuthorQuota, checkCeilings,
    type PackageWriteResult, type PackageCreateCaller,
} from './package-create.js';
import { emitChange } from '../../event-bus.js';
import { accountsNow, AccountGoneError } from '../../account/late-write.js';
import { manifestOf } from '../catalogue/package-catalog.js';
import { validatePackageComponents, packageInvalidRefusal } from './internal/package-validate.js';

export interface PackageImportDeps { storage: Storage; config: AimeatConfig }

/**
 * What a hand-uploaded ZIP's signature is worth here.
 *
 * THREE ANSWERS, AND THE MIDDLE ONE IS THE POINT. `undefined` — no signature, or one whose signer
 * this node has never heard of, so nothing is claimed. An `UpstreamRef` with `verifiedAt` set — the
 * signer is a peer, the signature checks out against their key, the components hash to what it
 * covers, and the signed component metadata matches manifest.yaml. An attestation from a peer that
 * signs no metadata gets the unverified `UpstreamRef` (no verifiedAt, no pinned key). `'INVALID'` — the signer IS a peer this node knows and the proof fails, which is a
 * refusal: a package claiming to come from somewhere it does not is worse than one claiming nothing.
 *
 * This road does not DEMAND a signature. Somebody moving their own package between their own nodes
 * should not have to peer them first. The federation road is where a signature is compulsory.
 */
export async function upstreamFromZip(
    parsed: ParsedPackage,
    peers: Map<string, PeerInfo>,
): Promise<UpstreamRef | undefined | 'INVALID'> {
    const doc = parsed.attestation as AttestationDoc | undefined;
    const d = doc?.descriptor;
    if (!d || typeof d.source_node !== 'string' || typeof doc?.signature !== 'string') return undefined;

    const base: UpstreamRef = {
        node: d.source_node,
        url: typeof d.source_url === 'string' ? d.source_url : '',
        groupId: `${d.name}::${d.author}`,
        version: d.version,
        publishedAt: d.published_at,
        authorGhii: d.author_ghii,
        publicKey: '',
        verifiedAt: null,
    };

    const peer = [...peers.values()].find(p => p.nodeId === d.source_node);
    if (!peer?.publicKey) {
        // Nobody here can check it, so nothing here claims it was checked.
        return base;
    }

    if (!(await verifyAttestation(peer.publicKey, doc))) return 'INVALID';
    const digests = verifyComponentDigests(d, parsed.components);
    if (!digests.ok) return 'INVALID';
    // The signed component metadata too, where the source signs it (secaudit2026oct26).
    const metadata = await verifyComponentMetadata(peer.publicKey, doc, parsed.components);
    if (!metadata.ok) return 'INVALID';
    // An attestation without the metadata signature proves the bytes but not what manifest.yaml says
    // about them (an app's tools, data map, names), so it lands as unverified: no verifiedAt and no
    // pinned key, the same answer as a signer nobody here knows (secaudit 2026-10-31 inv-26).
    if (!metadata.checked) return base;

    return { ...base, publicKey: peer.publicKey, verifiedAt: new Date().toISOString() };
}

export interface PackageImportInput {
    parsed: ParsedPackage;
    /** Where the bytes came from, when they came from another node. */
    upstream?: UpstreamRef;
    /** How they arrived. Decides the changelog line when the package carries none. */
    via: 'zip' | 'pull';
    /** Run every check and write nothing (ZIP only); the answer lists the content problems. */
    dryRun?: boolean;
}

export async function importParsedPackage(
    deps: PackageImportDeps,
    caller: PackageCreateCaller,
    input: PackageImportInput,
): Promise<PackageWriteResult> {
    const { storage, config } = deps;
    const off = featureOff(config, 'packages');
    if (off) return off;
    const { parsed } = input;
    const owner = caller.owner;
    const accounts = caller.accounts ?? await accountsNow(storage, owner);
    const dryRun = input.dryRun === true && input.via === 'zip';
    const problems: string[] = [];
    /** A refusal: returned on a write, listed among the problems on a dry run. */
    const refused = (r: Extract<PackageWriteResult, { ok: false }> | PackageWriteResult | null): PackageWriteResult | null => {
        if (!r || r.ok) return null;
        if (!dryRun) return r;
        problems.push(`${r.code}: ${r.message}`);
        return null;
    };

    // The node's one answer to the count and the total size, the one create asks (checkCeilings). The
    // import asked only the count, so an archive could store about ten times the size create allows
    // (security review portion 29, coherence C1). A package already stored stays as it is.
    const normalized = normalizeComponents(parsed.components);
    const tooMany = refused(checkCeilings(config, normalized));
    if (tooMany) return tooMany;

    // The content checks the install will run, before the conflict, the quota and any write
    // (package-validate.ts; aimeat-apps RELEASE.md V1). A ZIP is a write by the person who uploads it.
    // A pull is not checked here: its bytes are the signed copy of a package another node already
    // holds, and the install on this node still runs its own checks.
    // An ODPS address from before the http(s) rule stays in a ZIP whose attestation a known node signed (an
    // export of a package stored there), and where this person's stored version of the package has it.
    const packageGroupId = `${parsed.name}::${owner}`;
    const existingGroup = await storage.listVersions(packageGroupId, 1, 0);
    if (input.via === 'zip') {
        const found = await validatePackageComponents(deps, parsed.components, {
            owner, packageName: parsed.name, restoring: !!input.upstream?.verifiedAt, storedComponents: existingGroup.versions[0]?.components,
        });
        if (found.length && !dryRun) return packageInvalidRefusal(found);
        problems.push(...found);
    }

    // Same name by a DIFFERENT author is a refusal; by the same author it is a new version. The
    // group id carries the owner, so the second case can only mean this person's own package.
    const conflict = refused(existingGroup.total > 0 && existingGroup.versions[0].author !== owner ? {
        ok: false, status: 409, code: 'CONFLICT',
        message: `Package "${parsed.name}" already exists by a different author`,
    } : null);
    if (conflict) return conflict;

    // The quota counts groups. A new version of a group the author already holds adds none, as
    // POST /versions has never checked it; only a new group is asked for (bundles/RELEASE.md Q1).
    if (existingGroup.total === 0) {
        const quota = refused(await checkAuthorQuota({ storage, config }, owner));
        if (quota) return quota;
    }

    const now = new Date().toISOString();
    const record: PackageRecord = {
        id: randomUUID(),
        packageGroupId,
        name: parsed.name,
        author: owner,
        authorGhii: await resolveGhii(storage, owner, config),
        version: await nextPackageVersion(storage, packageGroupId),
        changelog: parsed.changelog
            ?? (input.via === 'pull' ? `Pulled from ${input.upstream?.node ?? 'another node'}` : 'Imported from ZIP'),
        description: parsed.description ?? '',
        category: parsed.category ?? 'other',
        tags: parsed.tags ?? [],
        visibility: 'private',
        status: 'published',
        components: normalized,
        // What the package needs the installing node to have, which the install checks (package-expects.ts).
        manifest: manifestOf(parsed.expects ?? { cortex: [], extensions: [], packs: [] }, parsed.catalog ?? null),
        ...(input.upstream ? { upstream: input.upstream } : {}),
        createdAt: now,
        updatedAt: now,
    };

    if (dryRun) return { ok: true, dryRun: true, problems, package: record };
    try {
        const created = await accounts.write(() => storage.createPackage(record));
        emitChange('packages');
        return { ok: true, package: created };
    } catch (e) {
        if (e instanceof AccountGoneError) return { ok: false, status: e.status, code: e.code, message: e.message };
        const err = e as { message?: string; code?: string };
        if (err.message === 'PACKAGE_EXISTS' || err.code === 'SQLITE_CONSTRAINT_UNIQUE' || err.code === 'P2002') {
            return {
                ok: false, status: 409, code: 'CONFLICT',
                message: `Package "${parsed.name}" already exists for this author`,
            };
        }
        throw e;
    }
}
