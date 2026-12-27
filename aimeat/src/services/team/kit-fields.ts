/**
 * @file src/services/team/kit-fields.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The start step that gives the teams made earlier the record fields the team kit has got
 *   since (data/team-kit.ts): an item's `kind`, `from` and `answer`, and a decision's sharing fields. A
 *   workspace locks its schemas strict, so a team made before a field existed refused every record with it.
 *
 *   WHAT IT CHANGES. Only the lock of a team's own shared-knowledge items and of its own decisions, named
 *   by the team's record, and only by adding a property the lock does not have. A property that is there
 *   keeps its rule, and a lock without the kit's required fields is somebody's own schema and stays as it
 *   is. Nothing here throws: a lock that was not written is logged and the next start tries again.
 * @structure addTeamKitFieldsAtStart
 * @usage await addTeamKitFieldsAtStart(storage);   // server-bootstrap/config-init.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-tieto-kulkee-projektista-tiimiin-ja-yksikk-n).
 */
import type { Storage } from '../../storage/interface.js';
import { TEAM_KIT, TEAM_WS } from '../../data/team-kit.js';
import { logger } from '../../utils/logger.js';
import { readTeamRecord } from '../team-record/record.js';

const LOCK = /^organism\.([^.]+)\.w\.([^.]+)\.(shared\.items|shared\.decisions)$/;
type Shape = { required?: string[]; properties?: Record<string, unknown> };

const kitSchema = (workspace: number, namespace: string): Shape =>
  (TEAM_KIT.workspaces[workspace].spaces.find(s => s.namespace === namespace)?.schema ?? {}) as Shape;
const KIT = {
  'shared.items': { ws: 'shared' as const, schema: kitSchema(TEAM_WS.shared, 'shared.items') },
  'shared.decisions': { ws: 'decisions' as const, schema: kitSchema(TEAM_WS.decisions, 'shared.decisions') },
};

/** Add the kit's newer fields to every team's own locks. Answers the keys it changed. */
export async function addTeamKitFieldsAtStart(storage: Storage): Promise<string[]> {
  const changed: string[] = [];
  try {
    for (const lock of await storage.listSchemas('organism.')) {
      const at = LOCK.exec(lock.keyPattern);
      if (!at || lock.schemaMode !== 'strict') continue;
      const kit = KIT[at[3] as keyof typeof KIT];
      const has = (lock.schemaJson as Shape)?.properties;
      if (!has || !(kit.schema.required ?? []).every(k => k in has)) continue;
      const missing = Object.entries(kit.schema.properties ?? {}).filter(([k]) => !(k in has));
      if (!missing.length || (await readTeamRecord(storage, at[1]))?.workspaces[kit.ws] !== at[2]) continue;
      const schemaJson = { ...lock.schemaJson, properties: { ...has, ...structuredClone(Object.fromEntries(missing)) } };
      await storage.setSchema({ ...lock, schemaJson, updatedAt: new Date().toISOString() });
      changed.push(lock.keyPattern);
    }
  } catch (err) {
    logger.error('team: the newer record fields were not added to every team at start. The next start tries again.', { error: String(err) });
  }
  if (changed.length) logger.info('team: added the newer record fields to teams made earlier', { count: changed.length });
  return changed;
}
