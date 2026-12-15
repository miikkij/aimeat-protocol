/**
 * @file src/tool-dispatch/tool-call-defs-app-space.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tools of an app's own space, for the shell / local-call dispatch and the connector
 *   MCP: thin proxies over the REST routes in routes/app-space.ts, which ask the one access decision.
 *   test/unit/cli-tool-param-forwarding.test.ts invokes every handler.
 * @structure appSpaceCliTools[]
 * @usage import { appSpaceCliTools } from './tool-call-defs-app-space.js';
 * @version-history
 *   v1.3.2 — 2026-12-15 — aimeat_app_space_read by path asks the file route with `details=true` and answers the
 *     file's details, as the node MCP tool does; it fetched the bytes and failed to parse them as JSON.
 *   v1.3.1 — 2026-12-15 — aimeat_app_space_adopt refuses an action other than plan, copy or release
 *     (INVALID_INPUT), as the node MCP does; any other word was read as plan.
 *   v1.3.0 — 2026-12-09 — aimeat_app_space_adopt over /v1/apps/{appId}/space/adopt (app space phase 5).
 *   v1.2.0 — 2026-12-08 — aimeat_app_space_usage with by_part reads /space/overview (app space phase 4).
 *   v1.1.0 — 2026-12-08 — The row tools, over /v1/apps/{appId}/space/rows/{space}.
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { requiredString, optionalString, optionalNumber, optionalBoolean, optionalRecord, requiredArray, requiredValue, query } from './tool-call-helpers.js';

const enc = encodeURIComponent;
const base = (appId: string) => `/v1/apps/${enc(appId)}/space`;
const filePath = (path: string) => path.split('/').map(enc).join('/');

export const appSpaceCliTools: ConnectCliToolDefinition[] = [
  {
    // → GET /v1/apps/:appId/space/keys | /files
    name: 'aimeat_app_space_list',
    handler: ({ client }, input) => {
      const kind = requiredString(input, 'kind');
      // Both filters go on the wire: the keys route reads `prefix`, the files route `folder`.
      const q = query({
        side: optionalString(input, 'side'), limit: optionalNumber(input, 'limit'), cursor: optionalString(input, 'cursor'),
        prefix: optionalString(input, 'prefix'), folder: optionalString(input, 'folder'),
      });
      return client.get(`${base(requiredString(input, 'app_id'))}/${kind === 'files' ? 'files' : 'keys'}${q}`);
    },
  },
  {
    // → GET /v1/apps/:appId/space/keys/:key | /files/:path?details=true
    name: 'aimeat_app_space_read',
    handler: ({ client }, input) => {
      const key = optionalString(input, 'key');
      const side = optionalString(input, 'side');
      // A file is read as its details (and the text of a small text file), as the node MCP tool
      // answers; the bare file route answers the bytes, which this JSON client cannot parse.
      return key
        ? client.get(`${base(requiredString(input, 'app_id'))}/keys/${enc(key)}${query({ side })}`)
        : client.get(`${base(requiredString(input, 'app_id'))}/files/${filePath(requiredString(input, 'path'))}${query({ side, details: true })}`);
    },
  },
  {
    // → PUT /v1/apps/:appId/space/keys/:key
    name: 'aimeat_app_space_write',
    handler: ({ client }, input) => {
      const expected = optionalNumber(input, 'expected_version');
      const side = optionalString(input, 'side');
      return client.put(`${base(requiredString(input, 'app_id'))}/keys/${enc(requiredString(input, 'key'))}`, {
        value: requiredValue(input, 'value'), ...(expected !== undefined ? { expected_version: expected } : {}), ...(side ? { side } : {}),
      });
    },
  },
  {
    // → POST /v1/apps/:appId/space/files (content) | POST /v1/apps/:appId/space/upload-url
    name: 'aimeat_app_space_upload',
    handler: ({ client }, input) => {
      const content = optionalString(input, 'content');
      const mime = optionalString(input, 'mime_type');
      const side = optionalString(input, 'side');
      const body = { path: requiredString(input, 'path'), ...(mime ? { mime_type: mime } : {}), ...(side ? { side } : {}) };
      return content !== undefined
        ? client.post(`${base(requiredString(input, 'app_id'))}/files`, { ...body, content })
        : client.post(`${base(requiredString(input, 'app_id'))}/upload-url`, body);
    },
  },
  {
    // → DELETE /v1/apps/:appId/space/keys/:key | /files/:path
    name: 'aimeat_app_space_delete',
    handler: ({ client }, input) => {
      const key = optionalString(input, 'key');
      const q = query({ side: optionalString(input, 'side') });
      return key
        ? client.delete(`${base(requiredString(input, 'app_id'))}/keys/${enc(key)}${q}`)
        : client.delete(`${base(requiredString(input, 'app_id'))}/files/${filePath(requiredString(input, 'path'))}${q}`);
    },
  },
  {
    // → POST /v1/apps/:appId/space/promote
    name: 'aimeat_app_space_promote',
    handler: ({ client }, input) => {
      const prefix = optionalString(input, 'prefix');
      const folder = optionalString(input, 'folder');
      const only = optionalString(input, 'only');
      return client.post(`${base(requiredString(input, 'app_id'))}/promote`, {
        ...(prefix ? { prefix } : {}), ...(folder ? { folder } : {}), ...(only ? { only } : {}),
      });
    },
  },
  {
    // → GET /v1/apps/:appId/space/adopt, POST .../adopt, POST .../adopt/release
    name: 'aimeat_app_space_adopt',
    handler: ({ client }, input) => {
      const at = `${base(requiredString(input, 'app_id'))}/adopt`;
      const action = requiredString(input, 'action');
      const sources = Array.isArray(input.sources) ? (input.sources as unknown[]).filter((s): s is string => typeof s === 'string') : undefined;
      const body = sources?.length ? { sources } : {};
      if (action === 'copy') return client.post(at, body);
      if (action === 'release') return client.post(`${at}/release`, body);
      if (action === 'plan') return client.get(at);
      // Any other word was read as "plan": a mistyped "relase" planned in silence, where the node
      // MCP refuses it (mcp/app-space.ts).
      throw new Error('INVALID_INPUT: action is "plan", "copy" or "release".');
    },
  },
  {
    // → GET /v1/apps/:appId/space/usage
    name: 'aimeat_app_space_usage',
    handler: ({ client }, input) => {
      const at = base(requiredString(input, 'app_id'));
      if (optionalBoolean(input, 'by_part') !== true) return client.get(`${at}/usage`);
      const side = optionalString(input, 'side');
      return client.get(`${at}/overview${side ? `?side=${encodeURIComponent(side)}` : ''}`);
    },
  },
  {
    // → POST /v1/apps/:appId/space/rows/:space
    name: 'aimeat_app_space_rows_append',
    handler: ({ client }, input) => {
      const side = optionalString(input, 'side');
      return client.post(`${base(requiredString(input, 'app_id'))}/rows/${enc(requiredString(input, 'space'))}`, {
        rows: requiredArray(input, 'rows'), ...(side ? { side } : {}),
      });
    },
  },
  {
    // → GET /v1/apps/:appId/space/rows/:space
    name: 'aimeat_app_space_rows_read',
    handler: ({ client }, input) => {
      const where = optionalRecord(input, 'where');
      const q = query({
        side: optionalString(input, 'side'), order: optionalString(input, 'order'), mine: optionalBoolean(input, 'mine'),
        since: optionalString(input, 'since'), until: optionalString(input, 'until'), changed_since: optionalString(input, 'changed_since'),
        limit: optionalNumber(input, 'limit'), cursor: optionalString(input, 'cursor'),
        where: where ? JSON.stringify(where) : undefined,
      });
      return client.get(`${base(requiredString(input, 'app_id'))}/rows/${enc(requiredString(input, 'space'))}${q}`);
    },
  },
  {
    // → DELETE /v1/apps/:appId/space/rows/:space/:rowId
    name: 'aimeat_app_space_rows_delete',
    handler: ({ client }, input) => {
      const q = query({ side: optionalString(input, 'side') });
      return client.delete(`${base(requiredString(input, 'app_id'))}/rows/${enc(requiredString(input, 'space'))}/${enc(requiredString(input, 'row_id'))}${q}`);
    },
  },
];
