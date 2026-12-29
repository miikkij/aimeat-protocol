/**
 * @file src/services/computer-record/ready-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The notification a person gets when a computer the operator runs for them connects for the
 *   first time. The order was made on another page, some minutes before, so the person is told that the
 *   computer is ready and where they give it its first agents.
 * @structure tellComputerReady()
 * @usage startConnectorRegistry(ctx, { onFirstConnect: (owner, name) => tellComputerReady(storage, config, owner, name) });
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 9).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { notify } from '../notify.js';

/** Tell `owner` that the computer called `name` is ready. A notification that fails is logged; the computer works all the same. */
export async function tellComputerReady(storage: Storage, config: AimeatConfig, owner: string, name: string): Promise<void> {
  const account = `${owner}@${config.nodeId}`;
  try {
    await notify(storage, account, {
      type: 'computer_ready', title: 'Your agent computer is ready',
      body: `${name} is connected. Choose the agents that work on it.`,
      link: '/v1/home?agents=1', existingAccountOnly: true,
      i18n: { key: 'computer_ready', vars: { name } },
    });
    emitChange('notifications', account);
  } catch (err) {
    logger.warn('The notification that a computer is ready was not written', { event: 'computer.ready_notice_failed', owner, error: String(err) });
  }
}
