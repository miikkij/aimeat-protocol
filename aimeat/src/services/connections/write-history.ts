/**
 * @file src/services/connections/write-history.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write to a connected account that the connection's history records: today a
 *   calendar event (providers-calendar.ts, the `event` write resource). It wraps write.ts and adds the
 *   two things a write in a person's name needs and a file upload did not: the person can see
 *   afterwards what was written, by whom and where it is, and the same write asked twice is done once.
 *
 *   NO NEW STORE. The record is a publish attempt (storage openPublishAttempt), the ledger that
 *   already keeps what was published through a connection, who sent it and where it landed, and that
 *   GET /v1/connections/attempts and aimeat_connection_history already answer. The attempt's
 *   `storageKey` holds the write's label (for an event: the calendar, the times and the title), its
 *   `externalRef` the written thing's address at the provider, its `publisher` who wrote.
 *
 *   THE SAME WRITE IS DONE ONCE. The idempotency key is derived from the writer, the connection, the
 *   resource and the label, so a retry after a lost answer finds the first attempt and answers its
 *   address instead of writing a second event. An attempt that ended in a refusal wrote nothing and
 *   is tried again; one still in flight is answered as in progress. One the provider did not confirm
 *   may have been written: it is written again only with `retry_unconfirmed: true` in the parameters.
 *
 *   NOTHING IS RECORDED FOR A WRITE THAT COULD NOT BE TRIED: bad parameters, a connection without the
 *   write resource (a read connection) or without the permission. Those answer as write.ts answers
 *   them and leave no row, so the history holds only what was really sent to the provider.
 * @structure RecordedWrite · writeRecorded()
 * @usage const out = await writeRecorded(ctx, writer, connectionId, 'event', params);
 * @version-history
 *   v1.1.0 — 2026-12-25 — A write nobody confirmed is recorded as `unconfirmed` (security review portion 54).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, connections to the entrepreneur's own programs).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { ConnectContext } from './oauth.js';
import { findProvider } from './providers.js';
import { writeResource, type WritePayload, type WriteResult } from './write.js';
import { openAttempt } from './publish-gate.js';
import { announceConnectionChange } from './live.js';

const HOW_TO_RETRY = 'If it is not there, ask for the same write with retry_unconfirmed: true.';

/** What a recorded write answers: the write's own answer, plus its history row and whether it was a repeat. */
export type RecordedWrite =
  | (Extract<WriteResult, { ok: true }> & { historyId?: string; repeated?: boolean; link?: string | null })
  | Extract<WriteResult, { ok: false }>;

/**
 * Write one named resource, recording it when the resource declares a history. `writer` is the
 * resolved principal that asked (the owner, or an agent of theirs): the history says who wrote.
 * A resource without a history goes straight to write.ts and nothing is recorded.
 */
export async function writeRecorded(
  ctx: ConnectContext, writer: string, connectionId: string, resourceName: string,
  params: Record<string, unknown>, payload?: WritePayload,
): Promise<RecordedWrite> {
  const connection = await ctx.storage.getConnection(connectionId);
  const provider = connection ? findProvider(ctx.providers, connection.provider) : undefined;
  const resource = provider?.writeResources?.[resourceName];
  const history = resource?.history;
  // No history declared, or nothing this module can decide: write.ts answers, refusals included.
  if (!connection || !provider || !resource || !history) return writeResource(ctx, connectionId, resourceName, params, payload);

  // What can be refused without asking the provider is refused before a row exists.
  const granted = new Set(connection.scopes ?? []);
  if (connection.status !== 'active' || resource.requiresScopes.some((s) => !granted.has(s))) {
    return writeResource(ctx, connectionId, resourceName, params, payload);
  }
  let label: string;
  try {
    resource.url(params);
    if (resource.body !== 'bytes') resource.body(params);
    label = history.label(params);
  } catch (err) {
    return { ok: false, status: 400, code: 'BAD_PARAMETERS', message: (err as Error).message };
  }

  const { attempt, replay } = await openAttempt(ctx.storage, {
    id: randomUUID(),
    idempotencyKey: createHash('sha256').update([writer, connection.id, resourceName, label].join('\0')).digest('hex'),
    publisher: writer, connectionId: connection.id, delegationId: null, storageKey: label, status: 'in_flight',
  }, params.retry_unconfirmed === true);
  if (replay) {
    // The same write was asked before. One that landed is answered with its address; one that may
    // have landed waits for the caller's word; one in flight may be about to land.
    if (attempt.status === 'done') {
      return {
        ok: true, resource: resourceName, provider: provider.id, historyId: attempt.id, repeated: true,
        link: attempt.externalRef, data: { already_written: true, written_at: attempt.createdAt, link: attempt.externalRef },
      };
    }
    if (attempt.status === 'unconfirmed') {
      return {
        ok: false, status: 409, code: 'WRITE_UNCONFIRMED', unconfirmed: true,
        message: `The same write was sent on ${attempt.createdAt} and ${provider.label} did not confirm it, so it may be there. Look there first. ${HOW_TO_RETRY}`,
      };
    }
    return { ok: false, status: 409, code: 'WRITE_IN_PROGRESS', message: 'The same write is in progress. Wait for it, then read the history.' };
  }

  const out = await writeResource(ctx, connection.id, resourceName, params, payload);
  if (!out.ok) {
    await ctx.storage.updatePublishAttempt(attempt.id, {
      status: out.unconfirmed ? 'unconfirmed' : 'failed', error: `${out.code}: ${out.message}`.slice(0, 500),
    });
    announceConnectionChange(connection.principal);
    return out.unconfirmed ? { ...out, message: `${out.message} ${HOW_TO_RETRY}` } : out;
  }
  const link = history.ref(out.data);
  await ctx.storage.updatePublishAttempt(attempt.id, { status: 'done', externalRef: link });
  // The owner's open pages read the history again (the `connections` live domain).
  announceConnectionChange(connection.principal);
  return { ...out, historyId: attempt.id, repeated: false, link };
}
