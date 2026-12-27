/**
 * @file src/routes/knowledge/helpers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared closures for the knowledge package routes — identity resolution and the
 *   owner-scope memory lookup (GHII + all agents). Extracted from src/routes/knowledge.ts so the
 *   split route-group modules can share them. Extracted to satisfy max-file-lines.
 * @version-history
 *   2026-12-25 — findReadableManifest answers the caller's own copy before another account's older one.
 *   2026-12-13 — findReadableManifest reads through services/knowledge-record/package-copy.ts
 *     readablePackageCopy: an agent reads its owner's package by the owner-scope rule the MCP list uses
 *     (decision 1), and another account's younger copy at a package's key is never served as the package
 *     (decision 2). The unused `preferOwn` option is gone (decisions of 2026-12-13).
 *   2026-12-13 — firstPackageCopy moved to services/knowledge-record/package-copy.ts and is re-exported here;
 *     findReadableManifest takes its namespaces from packageNamespaces there, the list the operator's
 *     delete, review and list now read too (security review 2026-12-13, F-21dd9ee1de).
 *   v1.4.0 — 2026-11-28 — findReadableManifest picks with firstPackageCopy among every copy the caller
 *     may read (public, its own, one whose audience admits it), not among the public copies first, so
 *     another account's later public record no longer answers for a package shared with members or an
 *     organism; firstPackageCopy takes any row with a key, a creation time and an owner, for the
 *     catalogue (secaudit2026nov26 F6).
 *   2026-10-27 — findReadableManifest reads every public copy exactly at the key, accounts and agents
 *     together, and answers the first one written (firstPackageCopy): a later record of another
 *     account at a package's key no longer answers for the package (secaudit2026oct26).
 *   2026-10-22 — findReadableManifest takes `preferOwn`: the caller's own account is asked before the
 *     public scan, so the links read lists the caller's own package's rows even when another account
 *     holds a public record at the same key (secaudit 2026-10, v78).
 *   2026-10-21 — signedIn asks isAnonymousPrincipal (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/knowledge.ts (max-file-lines)
 *   v1.1.0 — 2026-07-16 — findOwnerScopeMemory batches the agent scan into one listMemoryForOwners
 *   v1.1.1 — 2026-09-29 — TARGET-082 V4: findOwnerScopeMemory is documented as the unchecked
 *     lookup for read-to-update; a route that puts its record in a response passes it through
 *     presentMemory first (packages-core.ts GET /v1/knowledge/:id does).
 *   v1.1.2 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts;
 *     secaudit 2026-10, C4).
 *   v1.2.0 — 2026-10-15 — findReadableManifest: the manifest a caller may read, shared by the package
 *     read and the reputation read, and whether it is the caller's own (feature-list audit 207).
 *   v1.3.0 — 2026-10-17 — findReadableManifest also finds a package whose sharing.audience is members
 *     or organism:<id>, when services/audience.ts admits the caller (plan doc-mvcn6c7e4e5q, V3.6).
 */
import type { Request } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { resolveIdentity, isOwnerInPerson, isForeignPrincipal, isSameOwner } from '../../utils/gaii.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { readerFor } from '../../services/classification/reader.js';
import { presentMemory } from '../../services/classification/present-memory.js';
import { firstPackageCopy, readablePackageCopy } from '../../services/knowledge-record/package-copy.js';
import { callerOf } from '../../middleware/caller.js';

// The first-copy rule lives in services/knowledge-record/package-copy.ts, where the operator's list reads it
// too; the routes keep importing it from here.
export { firstPackageCopy };

export type KnowledgeHelpers = {
  resolve: (req: Express.Request) => string;
  findOwnerScopeMemory: (
    req: Express.Request,
    key: string,
  ) => Promise<{ record: MemoryRecord; ownerGaii: string } | null>;
  findReadableManifest: (
    req: Express.Request,
    manifestKey: string,
  ) => Promise<{ record: MemoryRecord; own: boolean } | null>;
};

export function makeKnowledgeHelpers(config: AimeatConfig, storage: Storage): KnowledgeHelpers {
  const resolve = (req: Express.Request) => resolveIdentity(req.auth!, config.nodeId);

  // Find a memory record across the owner's scope (GHII + all agents).
  // Owner sessions store packages under GHII but agents store under GAII.
  // Returns the record + the actual ownerGaii it was found under.
  // Unchecked by classification: the sharing routes read it to update it. A route that returns the
  // record to the caller passes it through presentMemory (services/classification/present-memory.ts).
  async function findOwnerScopeMemory(req: Express.Request, key: string) {
    const callerGaii = resolve(req);
    const record = await storage.getMemory(callerGaii, key);
    if (record) return { record, ownerGaii: callerGaii };

    if (!isOwnerInPerson(req.auth)) return null;

    const ownerName = req.auth!.owner as string;
    const agents = await storage.getAgentsByOwner(ownerName);
    // One IN query for `key` across every owner agent (was getMemory per agent); same isLive
    // semantics as getMemory. Return the first agent (original order) that has it.
    const rows = await storage.listMemoryForOwners(agents.map(a => a.gaii), { prefix: key });
    const byGaii = new Map(rows.filter(r => r.key === key).map(r => [r.ownerGaii, r]));
    for (const agent of agents) {
      const agentRecord = byGaii.get(agent.gaii);
      if (agentRecord) return { record: agentRecord, ownerGaii: agent.gaii };
    }
    return null;
  }

  // The package manifest this caller may read, the one rule GET /v1/knowledge/:id and the reputation
  // read share (and the export and the link-target check), then what the classification reader shows. `own` says
  // whether the manifest is the caller's account's, which is who sees the moderation record. The
  // reputation read had its own lookup with no visibility filter, so an unlisted package answered to
  // anybody with its id (feature-list audit 207).
  // Which copy is read is services/knowledge-record/package-copy.ts readablePackageCopy, the one rule the links
  // read and the MCP tools ask too: of the caller's own account's copies the one the owner-scope rule of
  // aimeat_knowledge_list shows it; when there is none, the first copy on this node when it is public or
  // its audience (members, organism:<id>) admits the caller. The own-account step read the principal
  // alone for an agent, so the owner's agent got the owner's package from aimeat_knowledge_get and 404
  // here (decision 1 of 2026-12-13); a copy another account wrote later at a private package's key
  // answered for the package (decision 2).
  async function findReadableManifest(req: Express.Request, manifestKey: string): Promise<{ record: MemoryRecord; own: boolean } | null> {
    const signedIn = !!req.auth && !isAnonymousPrincipal(req.auth);
    const caller = signedIn ? callerOf(req as Request, config.nodeId, storage) : null;
    const read = await readablePackageCopy(storage, config.nodeId, { caller, auth: req.auth }, manifestKey);
    const record = read.record;
    let own = read.own;
    if (record && !own && signedIn && !isForeignPrincipal(req.auth)) {
      own = isSameOwner(record.ownerGaii, `${req.auth!.owner}@${config.nodeId}`);
    }
    if (!record) return null;
    const shown = await presentMemory(readerFor({ storage, config }, req.auth), record);
    return shown ? { record: shown, own } : null;
  }

  return { resolve, findOwnerScopeMemory, findReadableManifest };
}
