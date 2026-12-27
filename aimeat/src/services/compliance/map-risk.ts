/**
 * @file src/services/compliance/map-risk.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One app's data map for the reader who asked, with the content risk field the plain memory
 *   read of the same record gives. A map is text its maker wrote, and the build guide sends an AI to read
 *   it before it works on an app, so another person's map is checked as their other records are: marked,
 *   told with a warning, or left out while it is held.
 *
 *   A file of its own, beside data-map-access.ts and not in it: the risk reads load the decision service,
 *   which reads a data map, so an import from there would close a run-time cycle.
 *
 *   NOT ASKED for the app's owner and what acts for them (their own words), for a person in the browser
 *   (recordsForReader), or for a reader with no sign-in, as on GET /v1/memory/{gaii}/{key}.
 * @structure readProgramMapForReader(storage, config, caller, reader, appRef, at) · mapRiskOut(out)
 * @usage const out = await readProgramMapForReader(storage, config, mapCaller, callerOf(req), 'alice/shop.html', at);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, F-e1256bed3f).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { recordsForReader, type RiskReader } from '../content/risk-read.js';
import type { ContentRisk } from '../content-risk/risk-types.js';
import { readProgramMap, type DataMapCaller, type DataMapRefusal, type ProgramMapResult } from './data-map-access.js';

/** The map as readProgramMap answers it, and what the content risk rules say about it for this reader. */
export type ReadMapResult = Omit<ProgramMapResult, 'mapRecord'> & { contentRisk?: ContentRisk; contentRiskWarning?: string };

/**
 * readProgramMap for a surface that hands the map out. `reader` is who reads, or null with no sign-in; a
 * held map is answered as null with the field that says so.
 */
export async function readProgramMapForReader(
  storage: Storage, config: AimeatConfig, caller: DataMapCaller | null, reader: RiskReader | null, appRef: string, at: string,
): Promise<ReadMapResult | DataMapRefusal> {
  const out = await readProgramMap(storage, config, caller, appRef, at);
  if ('refusal' in out) return out;
  const { mapRecord, ...map } = out;
  if (!mapRecord || !reader) return map;
  const { records: [asked], warning } = await recordsForReader({ storage, config }, reader, [mapRecord]);
  return {
    ...map,
    ...(asked?.risk?.held ? { dataMap: null } : {}),
    ...(asked?.risk ? { contentRisk: asked.risk } : {}),
    ...(warning ? { contentRiskWarning: warning } : {}),
  };
}

/** The two fields as the REST read and aimeat_datamap_get answer them, named as on the memory reads. */
export function mapRiskOut(out: ReadMapResult): { content_risk?: ContentRisk; content_risk_warning?: string } {
  return {
    ...(out.contentRiskWarning ? { content_risk_warning: out.contentRiskWarning } : {}),
    ...(out.contentRisk ? { content_risk: out.contentRisk } : {}),
  };
}
