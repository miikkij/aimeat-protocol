/**
 * @file src/services/appdev/microservices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `microservices` part of aimeat_appdev_overview: when an app's server-side work has
 *   outgrown an extension, which Microservices Central the builder may put a service on, and the
 *   criteria for suggesting one at all.
 *
 *   TWO PLACES A CENTRAL IS NAMED. The person's own: the memory record `microservices.central`
 *   ({ url, project? }) in their namespace, written when an admin of that Central approved their
 *   access request. The node's: the operator setting AIMEAT_MSC_CENTRAL_URL
 *   (config.microservicesCentralUrl), a Central the operator offers every account. The person's own
 *   wins. Neither holds a key: the person's key lives in their own AI client's connection to that
 *   Central, and an app's key in its extension's secret setting, so nothing here can call Central.
 *
 *   THE NODE NEVER CONNECTS TO A CENTRAL. It only names the address to the builder; the builder's AI
 *   and the extension's ctx.fetch make every call. That is also why the record is not configuration
 *   the server acts on (security/trusted-key-exemptions.json).
 *
 *   The owner's record is read as the caller may: through ownerScopeView (an agent without
 *   memory:read-as-owner sees it only when it is not private) and then the caller's classification
 *   reader, as every content read is.
 *
 *   DATA VOLUME IS ASKED OF THE NODE'S STORES FIRST. `stores_first` names each store with this node's
 *   own limits and the setting that raises each one. The criterion measured volume against memory
 *   records alone, so a builder's AI told a person that a register of 100 000 records needed a
 *   database service of its own, when one organism workspace row space holds it.
 * @structure MICROSERVICES_RECORD_KEY · centralUrl(v) · storesFirst(config) · microservicesFor(storage, config, ownerGhii, view, reader)
 * @usage import { microservicesFor } from './appdev/microservices.js'; (services/appdev/overview.ts)
 * @version-history
 *   v1.2.0 — 2026-12-12 — `next`: on a Central with people, the AI gets its key with a device code
 *     the person approves (wish-microservices-central-omistajan-kirjautuminen-ilman-api-avai).
 *   v1.1.0 — 2026-12-08 — `stores_first`: memory records, a workspace row space and an app space row
 *     space with this node's limits, and the rule that a limit is answered with these before a
 *     service; the volume criterion and `stay_with_extension` name the row spaces.
 *   v1.0.0 — 2026-11-07 — Initial (wish-mikropalvelu-osaksi-aimeatin-sovelluskehityst-ja-p-syrekiste).
 */

import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { ownerScopeView } from '../owner/scope-read.js';
import type { OwnerScopeViewer } from './kb.js';
import type { ContentReader } from '../classification/reader.js';
import { presentMemory } from '../classification/present-memory.js';
import { MAX_INDEX_ON } from '../workspace/meta.js';
import { MAX_APPEND_BATCH } from '../workspace-rows/row-service.js';

/** The person's own Central, in their namespace. */
export const MICROSERVICES_RECORD_KEY = 'microservices.central';

/**
 * Where data lives on this node before any service, each with this node's limits and the setting
 * that raises the limit, and the rule for answering a limit.
 */
export function storesFirst(config: AimeatConfig): { rule: string; stores: string[] } {
  return {
    rule: 'Data volume alone is no reason for a service. When the data looks too large, find the store below that holds it, '
      + 'and tell the person the options with these numbers, your recommendation first. Each limit is this node\'s setting, '
      + 'and the node\'s operator can raise it. Suggest a service for volume only when no store fits, and say which stores you ruled out and why.',
    stores: [
      `memory records, for one person's own data and small collections: ${config.memoryMaxValueSizeKb} kB per value and `
        + `${config.memoryMaxKeysPerAgent} keys per principal (AIMEAT_MEMORY_MAX_KEYS). One key holds a whole collection, so count records, not keys.`,
      `an organism workspace row space, for a group's register or log (licences, customers, products, events): `
        + `${config.wsRowsMaxPerWorkspace} rows per workspace (AIMEAT_WS_ROWS_MAX_PER_WORKSPACE), ${config.wsRowsQuotaMb} MB of rows `
        + `per organism (AIMEAT_WS_ROWS_QUOTA_MB), ${config.wsRowsMaxRowKb} kB per row (AIMEAT_WS_ROWS_MAX_ROW_KB). `
        + `It takes ${MAX_APPEND_BATCH} rows per write, a rowId makes a write repeatable and replaces the row, up to ${MAX_INDEX_ON} fields are indexed, `
        + 'and a paging cursor reads it (aimeat_workspace_rows_append, aimeat_workspace_rows_read). A register larger than one workspace is split across workspaces.',
      `an app space row space, for rows every user of one app reads and its users or builders add: ${config.appSpaceMaxRows} rows `
        + 'per row space (AIMEAT_APP_SPACE_MAX_ROWS), declared in the data map\'s space.rows (aimeat_app_space_rows_append, aimeat_app_space_rows_read).',
    ],
  };
}

/** An http(s) address with no credentials in it, without a trailing slash; null otherwise. */
export function centralUrl(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim() || v.length > 300 || !URL.canParse(v.trim())) return null;
  const u = new URL(v.trim());
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return null;
  return u.toString().replace(/\/+$/, '');
}

export async function microservicesFor(
  storage: Storage, config: AimeatConfig, ownerGhii: string, view: OwnerScopeViewer, reader: ContentReader,
): Promise<Record<string, unknown>> {
  const record = await storage.getMemory(ownerGhii, MICROSERVICES_RECORD_KEY);
  const inScope = record && ownerScopeView([record], view.principal, view.readsAll).length > 0 ? record : null;
  const shown = inScope ? await presentMemory(reader, inScope) : null;
  const value = (shown?.value ?? null) as { url?: unknown; project?: unknown } | null;
  const ownUrl = centralUrl(value?.url);
  const nodeUrl = centralUrl(config.microservicesCentralUrl);
  const project = typeof value?.project === 'string' && value.project ? value.project : null;
  const central = ownUrl
    ? { url: ownUrl, from: 'owner', ...(project ? { project } : {}), mcp: `${ownUrl}/mcp` }
    : nodeUrl ? { url: nodeUrl, from: 'node', mcp: `${nodeUrl}/mcp` } : null;
  const timeoutS = Math.round(config.extensionTimeoutMs / 100) / 10;

  return {
    central,
    ...(value && !ownUrl ? { record_problem: `${MICROSERVICES_RECORD_KEY} holds no usable url (an http or https address without a user name or password); it is ignored.` } : {}),
    suggest_when: [
      `the work takes longer than one extension run (${timeoutS} s of CPU, ${config.extensionMaxMemoryMb} MB on this node), or many runs chained for one answer`,
      'a process or a connection stays open: a websocket, a queue consumer, a feed followed all day',
      'a language or a library the extension sandbox cannot load: Python, a native binary, a model',
      'a relational database of its own (queries that join tables, transactions across several records), or more data than every store in `stores_first` holds',
      'the data is to be kept apart from the node, for performance or separation',
      'a service that already runs elsewhere is to be adopted',
    ],
    stores_first: storesFirst(config),
    stay_with_extension: 'When an extension, memory records and row spaces cover the work, stay with them: a service is one more thing that runs, costs and needs looking after. Suggest one in a sentence that says why, and build it only on the person\'s yes.',
    next: central
      ? `Have the person connect ${central.mcp} to their AI with their own key (claude mcp add --transport http msc ${central.mcp} --header "Authorization: Bearer <their key>"), then call msc_guide and msc_whoami there and follow them. When they have no key and the Central has people (GET ${central.url}/v1/auth/config answers), ask for one with a device code (POST ${central.url}/v1/device/code), give them the address it returns to approve, and poll /v1/device/token: nobody copies a key.`
      : 'No Central is named for this person. When a service would fit, tell them so and that they need a Microservices Central: the operator can name one for the node (AIMEAT_MSC_CENTRAL_URL), or they ask one for access and keep its address in the memory record named in `record`. Never build the service somewhere else.',
    record: `aimeat_memory_write { key: "${MICROSERVICES_RECORD_KEY}", value: { url, project }, visibility: "owner" } names the person's own Central and their project there. Never a key in it.`,
    skill: 'node:aimeat-extension-builder, section 11 (when an extension is not enough): the access request, the keys, the extension that calls the service, the data map',
  };
}
