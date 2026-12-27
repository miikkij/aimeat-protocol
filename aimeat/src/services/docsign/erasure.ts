/**
 * @file src/services/docsign/erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an account erasure does with the signing requests of the account, and what the
 *   account's data export carries of them. They are kept in the reserved `sys:docsign` namespace,
 *   which no per-identity delete reaches, so a request nobody had signed stayed with the names and
 *   email addresses in it, open, after its maker was gone.
 *
 *   A request the person or one of their agents made and nobody signed goes for good, by the rule
 *   deleteRequest has, with the files kept for it, and so do the ones they had deleted and that wait in
 *   the deleted-memory bin. A request that carries a signature stays as it is: it is the evidence of
 *   everyone who signed it. A request somebody else made stays theirs. The records that only list the
 *   person's requests go. Which requests are the person's is read from the requests (request-store.ts
 *   accountRequests), so an agent deleted before the account is counted too.
 *
 *   WHAT IS WRITTEN BESIDE THE ERASURE (sweepSigningAfterErasure). Until the erasure commits, another
 *   process still finds the account, so a request made or a wallet's PDF stored there meanwhile lands
 *   after the step. The sweep after the commit takes those, and closes the person's wallet sessions. A
 *   write that lands after the sweep asks for the account again and takes itself back (account-mark.ts).
 *
 *   The export carries whole what the person or their agents made, without the hash of a mailed link's
 *   token, and of a request somebody else made what it is about and the person's own signature.
 * @structure eraseUnsignedRequestsOf(ctx, ghii, identities, writtenUpTo?) → { removed, kept };
 *   sweepSigningAfterErasure(ctx, ghii, identities, line) → number;
 *   signingRequestsOf(storage, ghii, accountCreatedAt) → { made, asked_to_sign }
 * @usage await eraseUnsignedRequestsOf({ storage, config }, ghii, [ghii, ...agents.map(a => a.gaii)]);
 * @version-history
 *   v1.2.0 — 2026-12-23 — The sweep takes the classification labels of the signing files too (security
 *     review portion 51, change-prover).
 *   v1.1.0 — 2026-12-23 — The requests are found from the requests, not from the lists; a deleted one goes
 *     from the bin too; sweepSigningAfterErasure (security review portion 51, change-prover).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51, C1).
 */
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { removeStorageFile } from '../stored-files/write.js';
import { type DocSignature, type DocSignRecord } from './internal/request-types.js';
import { DocsignError, type DocsignCtx } from '../docsign-record/errors.js';
import { accountRequests, binnedRequestsBy, forgetIndexes, identitiesOf, purgeRequest } from './internal/request-store.js';
import { predatesAccount, removeUnsigned } from './records.js';
import { closeWalletSessionsOf } from './eudi.js';

/** Made by the account: the person, or an agent of theirs, deleted or not. */
const madeBy = (rec: DocSignRecord, ghii: string): boolean => ownerGhiiOf(rec.createdBy) === ghii;

const refusedWith = (err: unknown, code: string): boolean => err instanceof DocsignError && err.code === code;

/** With `writtenUpTo` (an ISO time), only what was made up to it: the name's next holder keeps their own. */
export async function eraseUnsignedRequestsOf(
  ctx: DocsignCtx, ghii: string, identities: readonly string[], writtenUpTo?: string,
): Promise<{ removed: number; kept: number }> {
  let removed = 0;
  let kept = 0;
  const inTime = (rec: DocSignRecord) => !writtenUpTo || Date.parse(rec.createdAt) <= Date.parse(writtenUpTo);
  const listedFor = new Set(identities);
  for (const rec of await accountRequests(ctx.storage, ghii)) {
    if (!inTime(rec)) continue;
    for (const i of identitiesOf(rec, ghii)) listedFor.add(i);
    if (!madeBy(rec, ghii)) continue;
    try {
      await removeUnsigned(ctx, rec.id, ghii);
      removed++;
    } catch (err) {
      // Signed, now or while this ran: a record that stays. Deleted while this ran: gone already. Any
      // other error fails the erasure's step.
      if (refusedWith(err, 'HAS_SIGNATURES')) kept++;
      else if (!refusedWith(err, 'NOT_FOUND')) throw err;
    }
  }
  // Out of the bin too, where the removal above and the person's own deletes put them.
  for (const rec of await binnedRequestsBy(ctx.storage, ghii)) if (inTime(rec)) await purgeRequest(ctx.storage, rec.id);
  await forgetIndexes(ctx.storage, ghii, listedFor, writtenUpTo);
  return { removed, kept };
}

/** Where the node keeps the PDFs of signing requests in a signer's files (eudi.ts). */
const DOCSIGN_FILES = 'docsign/';
const FILE_PAGE = 500;

/**
 * After the erasure's commit: close the person's wallet sessions, and remove the unsigned requests, the
 * signing files and their labels written beside the erasure, up to `line`. Answers how many it removed.
 */
export async function sweepSigningAfterErasure(ctx: DocsignCtx, ghii: string, identities: readonly string[], line: string): Promise<number> {
  closeWalletSessionsOf(ghii, line);
  let { removed } = await eraseUnsignedRequestsOf(ctx, ghii, identities, line);
  let after: string | undefined;
  for (;;) {
    const page = await ctx.storage.listStorageFilesPage(ghii, { prefix: DOCSIGN_FILES, limit: FILE_PAGE, ...(after ? { after } : {}) });
    for (const f of page) {
      if (Date.parse(f.createdAt) > Date.parse(line)) continue;
      const out = await removeStorageFile(ctx, ghii, f.key);
      if (out.ok) removed++;
      else if (out.status !== 404) throw new Error(`the signing file ${f.key} was not removed: ${out.code}`);
    }
    if (page.length < FILE_PAGE) break;
    after = page.at(-1)!.key;
  }
  return removed + await sweepLabels(ctx.storage, ghii, line);
}

/** The classification labels of those files, up to `line`: a label is a row of its own and can outlive its file. */
async function sweepLabels(storage: Storage, ghii: string, line: string): Promise<number> {
  let removed = 0;
  let after: string | undefined;
  for (;;) {
    const rows = await storage.listContentLabels({ scope: ghii, kind: 'file', limit: FILE_PAGE, ...(after ? { after } : {}) });
    for (const row of rows) {
      if (!row.key.startsWith(DOCSIGN_FILES) || Date.parse(row.updatedAt) > Date.parse(line)) continue;
      if (await storage.deleteContentLabel(row)) removed++;
    }
    if (rows.length < FILE_PAGE) return removed;
    after = rows.at(-1)!.key;
  }
}

function shownSignature(sig: DocSignature): Record<string, unknown> {
  if (!sig.link) return { ...sig };
  const link: Partial<typeof sig.link> = { ...sig.link };
  delete link.linkHash;
  return { ...sig, link };
}

const shownSignatures = (rec: DocSignRecord, of?: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(rec.signatures).filter(([id]) => !of || ownerGhiiOf(id) === of).map(([id, s]) => [id, shownSignature(s)]));

/**
 * The `signing_requests` section of the account's data export. A request older than the account named
 * an earlier holder of the name and is left out, as the person's own list leaves it out.
 */
export async function signingRequestsOf(
  storage: Storage, ghii: string, accountCreatedAt: string | null,
): Promise<{ made: Record<string, unknown>[]; asked_to_sign: Record<string, unknown>[] }> {
  const made: Record<string, unknown>[] = [];
  const asked: Record<string, unknown>[] = [];
  for (const rec of await accountRequests(storage, ghii)) {
    if (predatesAccount(rec, accountCreatedAt)) continue;
    if (madeBy(rec, ghii)) {
      const links = Object.entries(rec.links ?? {}).map(([party, { hash: _hash, ...l }]) => [party, l] as const);
      made.push({ ...rec, signatures: shownSignatures(rec), ...(rec.links ? { links: Object.fromEntries(links) } : {}) });
    } else {
      const { id, state, title, message, createdBy, createdAt, completedAt, cancelledAt } = rec;
      asked.push({
        id, state, title, message, createdBy, createdAt, completedAt, cancelledAt,
        document: { sha256: rec.document.sha256, name: rec.document.name, size: rec.document.size, mediaType: rec.document.mediaType },
        signatures: shownSignatures(rec, ghii),
      });
    }
  }
  return { made, asked_to_sign: asked };
}
