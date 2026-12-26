/**
 * @file src/services/federation/publications/internal/notices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The publisher's notices: a small document this node signs, never the content, sent when a
 *   change for a holder's audience is posted or the status of its own feedback changes. A holder gives
 *   its address with holder-ops.ts notifyOp.
 *
 *   WHO IS SENT ONE. Every kept address whose credential is live: one the publisher or a holder revoked,
 *   anywhere in its chain, and one that has ended get nothing. An address kept before 2026-12-23 has only
 *   its own serial, so what is above it is known again from the holder's next pull (holder-ops.ts
 *   changesOp), and it ends KEPT_WITHOUT_END_MS after it was given.
 *
 *   ONE ROUND. An address is sent the same notice once, however many credentials name it: a receiver
 *   takes a notice once. The publisher's own partners come first, PARALLEL requests at a time, and a round
 *   stops after ROUND_MS; the log says how many addresses it did not reach. A notice is sent once, and the
 *   change stream and the status stay the source of truth.
 * @structure ROUND_MS · KEPT_WITHOUT_END_MS · dropNotifyOf() · deliverNotice() · liveNotifyEntries() ·
 *   sendNotices()
 * @usage void sendNotices(deps, owner, id, { change: 4, change_kind: 'update' }, n => audienceMatches(audience, n.tags));
 * @version-history
 *   v1.0.0 — 2026-12-23 — sendNotices moved here from publisher.ts; revoked and ended holders are left out, an
 *     address is sent a notice once, and a round has a time limit (security review portion 47).
 *     dropNotifyOf asks its caller about the whole chain, not one serial (change-prover run on portion 47).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage } from '../../../../storage/interface.js';
import { safeFetch } from '../../../../utils/url-validator.js';
import { logger } from '../../../../utils/logger.js';
import { signDocument, type SignedDocument } from '../../network/documents.js';
import { NOTICE_KIND } from '../documents.js';
import { chainRevoked, readChainRecord } from './chain-record.js';
import { changeFollowers, readFollowers, readPublication, type NotifyEntry, type PublicationRecord } from '../store.js';

interface NoticeDeps { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs'> }

const PARALLEL = 8;
/** The longest one round of notices takes. A receiver takes a notice for five minutes after it was signed. */
export const ROUND_MS = 120_000;
/** The longest a credential lasts, for an address kept without its credential's end. */
export const KEPT_WITHOUT_END_MS = 730 * 86_400_000;

/**
 * Forget, in each of `ids`, the addresses whose credential was revoked: `ended` gets the credential's
 * serials, or its own serial alone for an address kept before 2026-12-23.
 */
export async function dropNotifyOf(
  storage: Storage, owner: string, ids: Iterable<string>, ended: (serials: readonly string[], complete: boolean) => boolean,
): Promise<void> {
  for (const id of ids) {
    await changeFollowers(storage, owner, id, f => {
      const gone = Object.entries(f.notify).filter(([leaf, n]) => ended(n.serials ?? [leaf], !!n.serials));
      if (!gone.length) return false;
      for (const [leaf] of gone) delete f.notify[leaf];
      return undefined;
    });
  }
}

/** The kept addresses whose credential is live, the publisher's own partners first. */
export async function liveNotifyEntries(storage: Storage, pub: PublicationRecord): Promise<Array<NotifyEntry & { serial: string }>> {
  const { notify } = await readFollowers(storage, pub.owner, pub.id);
  const now = Date.now();
  const revoked = new Set(pub.revoked);
  const ends = new Map(pub.issued.map(i => [i.serial, i.expires_at]));
  const chains = new Map<string, Awaited<ReturnType<typeof readChainRecord>>>();
  const out: Array<NotifyEntry & { serial: string }> = [];
  for (const [serial, n] of Object.entries(notify)) {
    const serials = n.serials ?? [serial];
    if (serials.some(s => revoked.has(s))) continue;
    const end = Date.parse(n.expires_at ?? ends.get(serial) ?? '');
    if ((Number.isFinite(end) ? end : Date.parse(n.at) + KEPT_WITHOUT_END_MS) <= now) continue;
    if (n.serials && n.serials.length > 1) {
      const root = n.serials[0]!;
      if (!chains.has(root)) chains.set(root, await readChainRecord(storage, pub.owner, root));
      if (chainRevoked(chains.get(root)!, n.serials)) continue;
    }
    out.push({ ...n, serial });
  }
  return out.sort((a, b) => (a.serials?.length ?? 1) - (b.serials?.length ?? 1));
}

/**
 * Send one signed notice to each of `urls`, PARALLEL at a time, until ROUND_MS has gone. `status` is 0 for
 * an address that did not answer; one the round did not reach is not in the answer. Never throws.
 */
export async function deliverNotice(
  deps: NoticeDeps, urls: Iterable<string>, signed: SignedDocument, about: Record<string, unknown>,
): Promise<Map<string, number>> {
  const queue = [...new Set(urls)];
  const out = new Map<string, number>();
  const until = Date.now() + ROUND_MS;
  const body = JSON.stringify({ notice: signed });
  const worker = async (): Promise<void> => {
    for (;;) {
      const left = until - Date.now();
      const url = left > 0 ? queue.shift() : undefined;
      if (url === undefined) return;
      try {
        const r = await safeFetch(url, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body,
          signal: AbortSignal.timeout(Math.min(left, deps.config.federationTimeoutMs ?? 5000)), toPeer: true,
        });
        // The status is the answer; the body is only released.
        await r.body?.cancel().catch((err: unknown) => { logger.debug('publication notice: the answer\'s body was not released', { ...about, error: String(err).slice(0, 200) }); });
        out.set(url, r.status);
      } catch (err) {
        out.set(url, 0);
        logger.info('A publication notice was not delivered', { ...about, error: String(err).slice(0, 200) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, worker));
  if (queue.length) logger.warn('A round of publication notices ended before every address was sent one', { ...about, sent: out.size, left: queue.length });
  return out;
}

/** Send one signed notice to every live holder that asked and that `pick` takes. Never throws. */
export async function sendNotices(
  deps: NoticeDeps, owner: string, id: string, notice: Record<string, unknown>, pick: (n: NotifyEntry & { serial: string }) => boolean,
): Promise<number> {
  try {
    const pub = await readPublication(deps.storage, owner, id);
    if (!pub) return 0;
    const to = (await liveNotifyEntries(deps.storage, pub)).filter(pick);
    if (!to.length) return 0;
    const doc = { kind: NOTICE_KIND, publisher: deps.config.nodeId, owner, publication: id, at: new Date().toISOString(), ...notice };
    const signed = await signDocument(deps.storage, doc);
    if (!signed) return 0;
    const answers = await deliverNotice(deps, to.map(n => n.url), signed, { publication: id });
    return [...answers.values()].filter(s => s >= 200 && s < 300).length;
  } catch (err) {
    logger.warn('The notices of a publication could not be sent', { publication: id, error: (err as Error).message });
    return 0;
  }
}
