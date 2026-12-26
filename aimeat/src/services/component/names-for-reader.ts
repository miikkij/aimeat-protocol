/**
 * @file src/services/component/names-for-reader.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which apps and which cortexes a "used by" answer may name to one reader: the apps the app
 *   list shows them (services/dependency-map.ts visibleAppRefs) and the cortexes the cortex list shows
 *   them (services/cortex/cortex-list.ts listVisibleCortexes). GET /v1/dependencies, GET /v1/extensions,
 *   aimeat_extension_list and aimeat_extension_get ask here. The counts beside the names stay over
 *   everyone.
 * @structure ReaderNames · namesForReader(storage, nodeId, reader)
 * @usage
 *   const { visible, cortexes } = await namesForReader(storage, config.nodeId, { auth: req.auth, operator });
 *   usedBySummary(deps.byExtension.get(name), visible, cortexes);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, F-70907eeaff, F-8c9788387e).
 */
import type { Storage } from '../../storage/interface.js';
import { isNodeAccount } from '../audience.js';
import { listVisibleCortexes } from '../cortex/cortex-list.js';
import { visibleAppRefs, type MapReader } from '../dependency-map.js';

export interface ReaderNames {
  /** `<owner>/<filename>` of every app the reader may be told about. */
  visible: Set<string>;
  /** The stored name of every cortex the reader may see. */
  cortexes: Set<string>;
}

export async function namesForReader(storage: Storage, nodeId: string, reader: MapReader): Promise<ReaderNames> {
  // A session of another node is not the account of the same name here, so it owns none of these.
  const ownerName = isNodeAccount(reader.auth) ? reader.auth!.owner! : '';
  const [{ visible }, cortexes] = await Promise.all([
    visibleAppRefs(storage, { ...reader, nodeId }),
    listVisibleCortexes(storage, { ownerName, isOperator: reader.operator === true }, nodeId, { lean: true }),
  ]);
  return { visible, cortexes: new Set(cortexes.map(c => c.name)) };
}
