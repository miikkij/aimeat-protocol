/**
 * @file src/services/cortex/lib-open.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a cortex library address loads for a caller who is not an account of this
 *   node, on a node that shows its content to its own signed-in accounts only
 *   (middleware/content-access-gate.ts). Only the node's own libraries do: the cortexes it ships in
 *   public/cortex-bundled and seeds under `system@` (utils/node-seed-lock.ts), such as
 *   aimeat-viewport and aimeat-input. They are code the node serves, as /v1/libs/ is, and they name
 *   no person, organism or app.
 *
 *   WHY NOT AN OWNER'S PUBLIC CORTEX. On such a node a public cortex library is one of the kinds the
 *   gate hides from callers without an account (services/closed-node-level.ts): public there means
 *   the node's signed-in accounts. A cortex an owner installed, public or private, stays closed here.
 *
 *   WHY IT MATTERS. An app loads these files with a plain <script src> from its own origin, which
 *   carries no session. The gate answered them SIGN_IN_REQUIRED (404 on an app origin), so every app
 *   built on aimeat-viewport or aimeat-input drew nothing on a signed-in-only node.
 * @structure cortexLibAddress(path) · strangerMayLoadCortexLib(storage, method, path)
 * @usage if (await strangerMayLoadCortexLib(storage, req.method, req.path)) return next();
 * @version-history
 *   2026-12-25 — A comment: a name several accounts hold answers its first holder (component-address/address.ts).
 *   v1.1.0 — 2026-12-19 — A library the operator put on the node's shelf (services/cortex-record/library.ts)
 *     loads as the shipped ones do.
 *   v1.0.0 — 2026-12-14 — Initial: the node's own cortex libraries load without a sign-in on a
 *     signed-in-only node, on the apex and on an app or page origin.
 */
import type { Storage } from '../../storage/interface.js';
import { findCortex } from '../component-address/address.js';
import { splitPinnedName } from '../component-address/versions.js';
import { isNodeSeedLock } from '../../utils/node-seed-lock.js';
import { logger } from '../../utils/logger.js';
import { isNodeShelfLibrary } from '../cortex-record/library.js';

/**
 * GET /v1/cortex/:name/libs/:libFile and GET /v1/cortex/:owner/:name/libs/:libFile, as
 * routes/cortex.ts registers them. `:name` may carry a pinned version (`name@1.2.0`).
 */
const CORTEX_LIB = /^\/v1\/cortex\/([^/]+)(?:\/([^/]+))?\/libs\/[^/]+$/;

/** The cortex address a lib path names (`name`, `name@1.2.0` or `owner/name`), or null. */
export function cortexLibAddress(path: string): string | null {
  const m = CORTEX_LIB.exec(path);
  if (!m) return null;
  let first: string;
  try { first = decodeURIComponent(m[1]); }
  catch (err) {
    // A malformed escape names no cortex; the gate refuses it as any other closed path.
    logger.debug('Cortex lib address with a malformed escape', { path, error: String(err) });
    return null;
  }
  return m[2] === undefined ? first : `${m[1]}/${m[2]}`;
}

/**
 * True when `path` is a lib file of an active cortex this node ships itself, or of a library its
 * operator put on the node's shelf. Any other cortex an owner installed answers false whatever its
 * visibility, so the gate refuses it as before.
 */
export async function strangerMayLoadCortexLib(
  storage: Storage,
  method: string,
  path: string,
): Promise<boolean> {
  if (method !== 'GET' && method !== 'HEAD') return false;
  const raw = cortexLibAddress(path);
  if (raw === null) return false;
  const { name } = splitPinnedName(raw);
  try {
    const record = await findCortex(storage, name);
    if (!record || record.status !== 'active') return false;
    // The node's own: what it ships, and a library its operator put on the node's shelf.
    return isNodeSeedLock(record.installedBy) || await isNodeShelfLibrary(storage, record);
  } catch (err) {
    // A failed read answers as a closed path does.
    logger.debug('Cortex lib address not resolved for a stranger', { path, error: String(err) });
    return false;
  }
}
