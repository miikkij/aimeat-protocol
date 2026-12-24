/**
 * @file src/cli/federation-join.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat join [url]` (@clack/prompts): the operator's join from the server's shell, through
 *   the same service as the Federation page and the MCP tool aimeat_admin_federation_join
 *   (services/federation/join.ts). It opens the node's storage, loads the node's own key (the one the
 *   node's card publishes), asks for the address and the tier, sends the signed introduction, and then
 *   waits for the other operator's approval and exchanges the keys itself, because the command's
 *   process ends with it. Nothing is written to .env.
 *
 * @structure
 *   - runFederationJoin(config, targetUrl?, locale?, opts?): the whole join; true only when the peer is saved.
 *     opts.tier (--tier) skips the tier question; opts.storage is the storage of a node already open (a
 *     test runs the command against the node it booted), and the command opens the node's own otherwise.
 *   - waitForApproval(...): asks the target every 10 s until it approves, rejects or Ctrl+C stops the wait
 *
 * @version-history
 *   v2.0.0 — 2026-12-22 — The join goes through joinNode, so the introduction is signed with the node's
 *     own key and names its target, and the operator chooses the tier. The command made a key of its
 *     own in .env (AIMEAT_PUBLIC_KEY, AIMEAT_PRIVATE_KEY), which is not the key the node's card
 *     publishes, and wrote AIMEAT_FEDERATION_ROLE and AIMEAT_GENESIS_URL to .env after a join; it does
 *     neither now. The pending-join file is gone: the local request in storage is the record, and a
 *     wait stopped with Ctrl+C still ends in a join when the node runs, because the target's approval
 *     calls this node's key exchange.
 *   2026-10-25 — saveFederationState says why it reads process.env.
 *   v1.4.0 — 2026-10-16 — doKeyExchange returns its outcome and sends `node_public_key`; every path that
 *     did not join returns false (QA audit F5-06).
 *   v1.3.0 — 2026-10-09 — .env lines through envLine, the file at mode 0600 (secrets audit S4d).
 *   v1.2.0 — 2026-10-06 — The introduction names the node it is for (A7).
 *   v1.1.0 — 2026-10-05 — Requests to peer nodes go through peerFetch (secaudit 2026-10, C6).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */

import * as p from '@clack/prompts';
import { createT, type Locale, type TFunction } from '../i18n.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { createStorage } from '../storage/storage-factory.js';
import { initializeNode } from '../auth/node-keys.js';
import { joinNode, completeJoin, readApprovalStatus, JOIN_TIERS, type JoinTier } from '../services/federation/join.js';
import { logger } from '../utils/logger.js';

const POLL_INTERVAL_MS = 10_000;

function bail(t: TFunction): never {
  // A cancel did not join anything: it says so and exits non-zero, so a script can tell it apart.
  p.cancel(t('join.cancelled'));
  process.exit(1);
}

/**
 * As init-wizard/helpers.ts, and subtracting for the same reason: @clack/prompts 1.8 made the
 * cancel a `unique symbol`, which no longer matches a `symbol` parameter. This copy keeps its own
 * `bail` because a cancelled join says `join.cancelled` on the way out, not `init.cancelled`.
 */
function checkCancel<T>(value: T, t: TFunction): Exclude<T, symbol> {
  if (p.isCancel(value)) bail(t);
  return value as Exclude<T, symbol>;
}

/**
 * Runs the join. Returns true only when the other server took the request and its key is saved here
 * as a peer; every other path (a refusal, a rejection, a wait stopped with Ctrl+C, a failed key
 * exchange) returns false, and the CLI entry exits non-zero on false.
 */
export async function runFederationJoin(
  config: AimeatConfig,
  targetUrl?: string,
  locale?: string,
  opts: { tier?: string; storage?: Storage } = {},
): Promise<boolean> {
  const t = createT((locale ?? 'en') as Locale);
  p.intro(t('join.title'));

  if (opts.tier !== undefined && !(JOIN_TIERS as readonly string[]).includes(opts.tier)) {
    p.log.error(t('join.tierInvalid', { tiers: JOIN_TIERS.join(', ') }));
    p.outro(t('join.notJoined'));
    return false;
  }

  if (!targetUrl) {
    targetUrl = checkCancel(await p.text({
      message: t('join.targetUrl'),
      placeholder: t('join.targetUrlPlaceholder'),
      validate: (val) => {
        if (!val) return t('join.targetUrlRequired');
        if (!val.startsWith('http://') && !val.startsWith('https://')) return t('join.targetUrlInvalid');
      },
    }), t);
  }

  const tier = (opts.tier as JoinTier | undefined) ?? checkCancel(await p.select({
    message: t('join.tierPrompt'),
    options: JOIN_TIERS.map(v => ({ value: v, label: t(`dashboard.fedTier_${v}`), hint: t(`join.tierHint_${v}`) })),
    initialValue: 'contact' as JoinTier,
  }), t) as JoinTier;

  // The node's own storage and key: the key the node's card publishes, made here when the node has none.
  const storage = opts.storage ?? await createStorage({
    provider: config.storageProvider,
    sqlitePath: config.sqlitePath,
    dbUrl: config.dbUrl ?? undefined,
  });
  if (!opts.storage) await initializeNode(config, storage);
  const deps = { config, storage };

  const s = p.spinner();
  s.start(t('join.sending'));
  const role = config.federationRole === 'operator' || config.federationRole === 'contributor' ? config.federationRole : undefined;
  const out = await joinNode(deps, { url: targetUrl, tier, role, background: false });
  if (!out.ok) {
    s.stop(t('join.refused', { code: out.code }));
    p.log.error(out.message);
    p.outro(t('join.notJoined'));
    return false;
  }
  const { target_node_id: node, target_url: url, request_id: requestId, status } = out.body;

  if (status !== 'auto_approved') {
    s.stop(t('join.sent', { node, id: config.nodeId }));
    const final = await waitForApproval(t, url, requestId);
    if (final === 'rejected') {
      await storage.updatePeeringRequest(requestId, { status: 'rejected' });
      p.outro(t('join.rejectedMessage', { node }));
      return false;
    }
    if (final === 'interrupted') {
      p.outro(t('join.waitStopped', { node }));
      return false;
    }
  } else {
    s.stop(t('join.autoApproved', { node }));
  }

  return finish(t, deps, url, node, tier, requestId);
}

/** Exchange the keys and save the peer; says what happened either way. */
async function finish(
  t: TFunction, deps: { config: AimeatConfig; storage: Storage }, url: string, node: string, tier: JoinTier, requestId: string,
): Promise<boolean> {
  const s = p.spinner();
  s.start(t('join.keyExchange'));
  let saved = false;
  try {
    saved = await completeJoin(deps, url, node, tier, requestId);
  } catch (e) {
    logger.warn('aimeat join: completing the join failed', { url, node, error: String(e) });
  }
  if (saved) {
    s.stop(t('join.keyExchangeDone'));
    p.outro(t('join.done', { node, tier: t(`dashboard.fedTier_${tier}`) }));
    return true;
  }
  // The other server's key exchange may have saved it first (the node runs beside this command).
  const peer = await deps.storage.getFederationPeer(node);
  if (peer) {
    s.stop(t('join.keyExchangeDone'));
    p.outro(t('join.done', { node, tier: t(`dashboard.fedTier_${peer.tier ?? tier}`) }));
    return true;
  }
  s.stop(t('join.keyExchangeFailed'));
  p.outro(t('join.notJoined'));
  return false;
}

/** Ask the target every 10 s whether its operator approved. Returns 'approved', 'rejected' or 'interrupted'. */
async function waitForApproval(
  t: TFunction,
  targetUrl: string,
  requestId: string,
): Promise<'approved' | 'rejected' | 'interrupted'> {
  const s = p.spinner();
  s.start(t('join.waitingApproval'));

  let interrupted = false;
  const onSigint = () => { interrupted = true; };
  process.on('SIGINT', onSigint);

  try {
    while (!interrupted) {
      await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
      if (interrupted) break;
      try {
        const status = await readApprovalStatus(targetUrl, requestId);
        if (status === 'approved' || status === 'auto_approved') {
          s.stop(t('join.approved'));
          return 'approved';
        }
        if (status === 'rejected') {
          s.stop(t('join.rejected'));
          return 'rejected';
        }
      } catch (err) {
        // A network error in one round: the next round asks again.
        logger.warn('aimeat join: the wait continues after a failed round', { error: String(err) });
      }
    }
    s.stop();
    return 'interrupted';
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
}
