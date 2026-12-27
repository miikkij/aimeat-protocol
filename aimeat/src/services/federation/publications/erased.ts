/**
 * @file src/services/federation/publications/erased.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What other servers are told when an account with publications or follows is erased.
 *
 *   A PUBLISHER'S ACCOUNT. Every holder that asked for notices gets one that says the publication is gone
 *   and when (`gone`, `erased_at`). The following server keeps its copy, marks the follow as ended and
 *   asks no more (follower.ts endFollows). A server on an older version takes it as any notice: it asks
 *   for the changes and is answered PUBLICATION_NOT_FOUND.
 *
 *   A FOLLOWER'S ACCOUNT. The publisher is asked, with the credential the follow had, to stop the notices
 *   to this server, as an unfollow asks. When somebody else here follows with the same credential, whose
 *   notices share the address, nothing is asked (follower.ts stopNotices).
 *
 *   KEPT AND SENT AGAIN. The erasure writes one record per publication and per follow into the
 *   publications' namespace (store.ts PUB_GAII, a system identity: a value there names addresses this
 *   node sends to, so no app or agent may write one) before it removes the rows, and the federation
 *   outbox job sends them (services/core-jobs/core-jobs.ts) until the other server has answered, at most KEEP_MS.
 *   A record holds what the message needs and no more: for a follow, the publisher and the credential; for a
 *   publication, its name and owner and the addresses.
 * @structure keepErasureNotices() · releaseErasureNotices() · retryErasureNotices()
 * @usage
 *   await keepErasureNotices(storage, name, { held });   // before erasePublicationsOf (services/owner/erasure.ts)
 *   await releaseErasureNotices(storage, held);          // after the commit (services/owner/internal/erasure-sweeps.ts)
 *   await retryErasureNotices({ storage, config });
 * @version-history
 *   v1.0.1 — 2026-12-23 — The messages of an erasure wait for its commit (change-prover run 2 on portion 47).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';
import { signDocument } from '../network/documents.js';
import { NOTICE_KIND } from './documents.js';
import { deliverNotice, liveNotifyEntries } from './internal/notices.js';
import { stopNotices, type FollowCall, type FollowRecord } from './follower.js';
import { PUB_GAII, listOwnerPublications, publicationKeys } from './store.js';

/** Beside the publications' own rows, under a system identity no principal can write to; the prefix is not one of an owner's. */
const PREFIX = 'erased.';
const KEEP_MS = 7 * 24 * 3600_000;
/** Longer than an erasure takes. */
const HELD_MS = 15 * 60_000;
/** Waits between the tries of the job: 5 min, 30 min, then every 2 hours. */
const WAITS_MS = [300_000, 1_800_000, 7_200_000];
const PAGE = 200;

interface Kept { id: string; at: string; attempts: number; next_at: string }
/** A publication that went with its owner's account, and the addresses that have not answered. */
interface GonePublication extends Kept { what: 'gone'; owner: string; publication: string; erased_at: string; urls: string[] }
/** A follow that went with its owner's account, whose notices the publisher is asked to stop. */
interface GoneFollow extends Kept { what: 'unfollow'; follow: FollowCall }
type KeptMessage = GonePublication | GoneFollow;

const parse = (v: unknown): KeptMessage | null => {
  const m = v && typeof v === 'object' ? v as Partial<KeptMessage> : null;
  return m && typeof m.id === 'string' && (m.what === 'gone' || m.what === 'unfollow') ? m as KeptMessage : null;
};
const isFollow = (v: unknown): v is FollowRecord => !!v && typeof v === 'object' && (v as FollowRecord).spec === 'aimeat.follow/1';

async function keep(storage: Storage, m: KeptMessage): Promise<void> {
  await updateRecord<KeptMessage | null>(storage, PUB_GAII, `${PREFIX}${m.id}`, parse, () => m, { tag: 'publication-erased' });
}

/**
 * Keep the messages an erasure of `owner` owes to other servers; the count kept. A step of the erasure of
 * its own, before the one that removes the rows: a failure here leaves that one to run.
 *
 * `held` gets the id of each, and the job then leaves them until releaseErasureNotices(), or HELD_MS when
 * the process stops before it: the job may run while the erasure is under way, when the person's own follow
 * is still there, and when the erasure may still be rolled back. With `madeUpTo` only what was made at or
 * before it, for the sweep after the commit, when somebody else may hold the name.
 */
export async function keepErasureNotices(storage: Storage, owner: string, opts: { held?: string[]; madeUpTo?: string } = {}): Promise<number> {
  const at = new Date().toISOString();
  const { held, madeUpTo } = opts;
  const later = (made: string): boolean => madeUpTo !== undefined && Date.parse(made) > Date.parse(madeUpTo);
  const base = (): Kept => {
    const id = randomUUID();
    held?.push(id);
    return { id, at, attempts: 0, next_at: held ? new Date(Date.now() + HELD_MS).toISOString() : at };
  };
  let kept = 0;
  for (const pub of await listOwnerPublications(storage, owner)) {
    if (later(pub.created_at)) continue;
    const urls = [...new Set((await liveNotifyEntries(storage, pub)).map(n => n.url))];
    if (!urls.length) continue;
    await keep(storage, { ...base(), what: 'gone', owner, publication: pub.id, erased_at: at, urls });
    kept++;
  }
  for await (const key of publicationKeys(storage, `follow:${owner}:`)) {
    const f = (await storage.getMemory(PUB_GAII, key))?.value;
    if (!isFollow(f) || later(f.followed_at) || f.ended_at ||Date.parse(f.expires_at) <= Date.now()) continue;
    const follow: FollowCall = { publisher: f.publisher, publisher_owner: f.publisher_owner, publication: f.publication, url: f.url, chain: f.chain };
    await keep(storage, { ...base(), what: 'unfollow', follow });
    kept++;
  }
  return kept;
}

/** After the erasure has committed and the rows are gone: the job may send the messages of these ids now. */
export async function releaseErasureNotices(storage: Storage, held: readonly string[]): Promise<void> {
  const now = new Date().toISOString();
  for (const id of held) {
    await updateRecord<KeptMessage | null>(storage, PUB_GAII, `${PREFIX}${id}`, parse, cur => (cur ? { ...cur, next_at: now } : UNCHANGED), { tag: 'publication-erased' });
  }
}

interface SendDeps { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'baseUrl' | 'federationTimeoutMs'> }
/** The other server gave an answer that a later try will not change. */
const isFinal = (status: number): boolean => status > 0 && status < 500 && status !== 408 && status !== 429;

/** One try. The message that is left, or null when nothing is. */
async function send(deps: SendDeps, m: KeptMessage): Promise<KeptMessage | null> {
  if (m.what === 'unfollow') {
    const out = await stopNotices(deps, m.follow);
    // It answers 502 when the publisher does not answer, and the publisher's own refusal otherwise.
    return out.ok || isFinal(out.status) ? null : m;
  }
  const doc = {
    kind: NOTICE_KIND, publisher: deps.config.nodeId, owner: m.owner, publication: m.publication, at: new Date().toISOString(),
    gone: true, erased_at: m.erased_at,
  };
  const signed = await signDocument(deps.storage, doc);
  if (!signed) return m;
  const answers = await deliverNotice(deps, m.urls, signed, { publication: m.publication, gone: true });
  const urls = m.urls.filter(u => !isFinal(answers.get(u) ?? 0));
  return urls.length ? { ...m, urls } : null;
}

/** The job: every kept message that is due is sent once; one older than KEEP_MS goes. */
export async function retryErasureNotices(deps: SendDeps): Promise<{ sent: number; kept: number; dropped: number }> {
  const out = { sent: 0, kept: 0, dropped: 0 };
  const { storage } = deps;
  let after: string | undefined;
  for (;;) {
    const rows = await storage.listMemory(PUB_GAII, { prefix: PREFIX, limit: PAGE, ...(after ? { after } : {}) });
    for (const row of rows) {
      const m = parse(row.value);
      if (!m) { await storage.deleteMemory(PUB_GAII, row.key); continue; }
      if (Date.now() - Date.parse(m.at) > KEEP_MS) {
        logger.warn('A message about an erased account\'s publication was given up after a week', { what: m.what });
        await storage.deleteMemory(PUB_GAII, row.key);
        out.dropped++;
        continue;
      }
      if (Date.parse(m.next_at) > Date.now()) { out.kept++; continue; }
      let left: KeptMessage | null = m;
      try {
        left = await send(deps, m);
      } catch (err) {
        logger.warn('A message about an erased account\'s publication could not be sent', { what: m.what, error: (err as Error).message });
      }
      if (!left) { await storage.deleteMemory(PUB_GAII, row.key); out.sent++; continue; }
      const next: KeptMessage = { ...left, attempts: m.attempts + 1, next_at: new Date(Date.now() + WAITS_MS[Math.min(m.attempts, WAITS_MS.length - 1)]!).toISOString() };
      await updateRecord<KeptMessage | null>(storage, PUB_GAII, row.key, parse, cur => (cur ? next : UNCHANGED), { tag: 'publication-erased' });
      out.kept++;
    }
    if (rows.length < PAGE) return out;
    after = rows[rows.length - 1]!.key;
  }
}
