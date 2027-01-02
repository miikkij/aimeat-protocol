/**
 * @file src/middleware/flat-answer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The top-level fields that a few endpoints answered before their answer became the response
 *   envelope (Core 2027-01, HTTP-01): the presigned upload endpoints, GET /v1/build, GET /v1/libs and the two
 *   setup calls of the admin page. A client outside the node reads those fields, so 5.1 sends them beside
 *   the envelope and names them with the Deprecation headers (HTTP-07); from FLAT_ANSWERS_REMOVED_IN the
 *   answer is the envelope alone.
 *
 *   The uses are not counted in GET /v1/stats: the node cannot see which of the two places a client reads.
 * @structure FLAT_ANSWERS_REMOVED_IN · besideEnvelope(res, fields, version?)
 * @usage
 *   res.json({ ...besideEnvelope(res, running), ...success(config.nodeId, running) });
 *   // the envelope comes last, so its own `ok`, `version` and `error` are the ones sent
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import type { Response } from 'express';
import { deprecationHeaders, removedFrom } from '../services/telemetry/deprecation.js';

/** The release whose answers no longer carry the old top-level fields. */
export const FLAT_ANSWERS_REMOVED_IN = '5.2.0';

/** The old top-level `fields` with the headers that announce their removal, or nothing from that release on. */
export function besideEnvelope(res: Response, fields: Record<string, unknown>, version?: string): Record<string, unknown> {
  if (removedFrom(FLAT_ANSWERS_REMOVED_IN, version)) return {};
  res.set(deprecationHeaders({ removedIn: FLAT_ANSWERS_REMOVED_IN }));
  return fields;
}
