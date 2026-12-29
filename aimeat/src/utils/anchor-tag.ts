/**
 * @file src/utils/anchor-tag.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tag that makes an agent record a connector's anchor: the holder of a computer's
 *   connection, which does no work (services/agent-record/anchor.ts). It is here so the storage layer can leave
 *   the anchors out of the agents the node counts in public (storage/withheld.ts).
 * @structure ANCHOR_TAG
 * @usage if ((agent.tags ?? []).includes(ANCHOR_TAG)) …
 * @version-history
 *   v1.0.0 — 2026-12-29 — Moved from services/agent-record/anchor.ts.
 */
export const ANCHOR_TAG = 'connector.anchor';
