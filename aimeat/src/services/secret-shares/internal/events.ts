/**
 * @file src/services/secret-shares/internal/events.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One event on a secret share: who acted (a person, an agent, or a code holder) and in
 *   whose name. The maker reads every event; a recipient reads their own pickups and the rest.
 *   An event never holds content, a code or a token.
 * @structure anonymousActor · record
 * @version-history
 *   v1.1.0 — 2026-12-14 — A deposit with no session is recorded as made with the link, as the share
 *     itself records it; it was recorded as made with the code (secaudit 2026-12, portion 9, C5).
 *   v1.0.0 — 2026-11-14 — Initial (wish-holvi-salaisuuksien-talletus-jako-ja-nouto-ihmisille-ja-agen).
 */
import type { Storage } from '../../../storage/interface.js';
import type { SecretShareEventKind } from '../../../storage/types/secret-shares.js';
import type { CallerContext } from '../../caller-context.js';
import { newEventId } from '../rules.js';
import { logger } from '../../../utils/logger.js';

/**
 * Who acted when no session did: the node ends a share, a deposit with no session came with the
 * deposit link (the share records `deposited_by: 'link'` too), and anything else came with the code.
 */
function anonymousActor(kind: SecretShareEventKind): 'node' | 'link' | 'code' {
  if (kind === 'ended') return 'node';
  return kind === 'deposited' ? 'link' : 'code';
}

/** Write one event. A failed write is logged and does not undo the act it records. */
export async function record(
  storage: Storage, shareId: string, kind: SecretShareEventKind, caller: CallerContext | null, detail: Record<string, string>,
): Promise<void> {
  try {
    await storage.addSecretShareEvent({
      id: newEventId(), shareId, at: new Date().toISOString(), kind,
      actor: caller?.principal ?? anonymousActor(kind),
      onBehalfOf: caller?.ownerGhii ?? anonymousActor(kind),
      detail,
    });
  } catch (err) {
    logger.warn('secret share: an event was not recorded', { shareId, kind, error: String(err) });
  }
}
