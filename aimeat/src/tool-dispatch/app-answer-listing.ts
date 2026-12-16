/**
 * @file src/tool-dispatch/app-answer-listing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app answers of the CLI dispatch and the connector MCP name where an app is listed
 *   with `listing` (listed, community, unlisted) alone. The REST routes keep the older `parked` boolean
 *   for their older clients, and it is true for community as well as unlisted, so an AI that read
 *   `parked: true` on an app listed to signed-in people told the person the app was "parked". The node
 *   MCP leaves the field out where it builds the answer (src/mcp/apps.ts, services/app/settings.ts);
 *   this does the same for the answers these surfaces pass on from REST.
 * @structure withoutParked
 * @usage return withoutParked(await client.get('/v1/apps'));
 * @version-history
 *   2026-12-16 -- Initial.
 */
import type { ApiResponse } from './api-client.js';

type Row = Record<string, unknown>;

const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A copy of the app row without `parked`; anything else as it came. */
function dropParked(v: unknown): unknown {
    if (!isRow(v) || !('parked' in v)) return v;
    const { parked, ...rest } = v;
    void parked;
    return rest;
}

/**
 * The answer without `parked` on the app it describes: the data itself (a publish or settings answer),
 * its `app` (aimeat_app_get) and each row of its `apps` (a catalogue list). A refusal passes unchanged.
 */
export function withoutParked(resp: ApiResponse): ApiResponse {
    if (resp.ok === false || !isRow(resp.data)) return resp;
    const data = dropParked(resp.data) as Row;
    if (isRow(data.app)) data.app = dropParked(data.app);
    if (Array.isArray(data.apps)) data.apps = data.apps.map(dropParked);
    return { ...resp, data };
}
