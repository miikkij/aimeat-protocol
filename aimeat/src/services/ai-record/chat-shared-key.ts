/**
 * @file chat-shared-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the operator pays the chat with one shared key.
 * @structure chatUsesSharedKey
 * @usage import { chatUsesSharedKey } from './chat-shared-key.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from goose/env.ts unchanged (folder boundaries, phase 4).
 */
import type { AimeatConfig } from '../../config.js';

/** True when the operator set AIMEAT_GOOSE_PROVIDER_API_KEY: one shared child, not metered per person. */
export function chatUsesSharedKey(config: Pick<AimeatConfig, 'gooseProviderApiKey'>): boolean {
  return !!config.gooseProviderApiKey;
}
