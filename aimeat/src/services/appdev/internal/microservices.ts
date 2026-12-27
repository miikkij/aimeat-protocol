/**
 * @file src/services/appdev/internal/microservices.ts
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
 *   Central, and an app's key in its extension's secret setting, so nothing in this file calls Central.
 *
 *   THE NODE CONTACTS A CENTRAL ONLY FOR AN APP: when the app's extension calls a service there
 *   (ctx.fetch, with the signed caller claim), and to read which roles a service has
 *   (services/app/msc-roles/), both with the key the extension holds. It never lists a person's
 *   services or applications: this file only names the address to the builder, and the builder's
 *   own connection reads what the Central holds. That is also why the record is not configuration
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
 *   APPLICATIONS ONLY BESIDE A NAMED CENTRAL. `applications` says that a Central may publish a whole
 *   application on its own address and that an app here shows it with aimeat-embed. It is left out
 *   when no Central is named, so a node without one never offers it.
 * @structure MICROSERVICES_RECORD_KEY · centralUrl(v) · storesFirst(config) · microservicesFor(storage, config, ownerGhii, view, reader) · applicationsPart()
 * @usage import { microservicesFor } from './appdev/microservices.js'; (services/appdev/overview.ts)
 * @version-history
 *   v1.4.1 — 2026-12-23 — `look_first` and the header no longer say the node never connects to a
 *     Central: since 2026-12-20 it reads a service's roles there, and an extension calls services.
 *   v1.4.0 — 2026-12-15 — `look_first` (what the Central already holds, before anything new) and
 *     `applications.data_map` (the rows that tie a host app to the application it shows)
 *     (wish-msc-n-kyy-aimeatissa-tietokarttarivi-sovellussivun-osio-ja-l).
 *   v1.3.0 — 2026-12-15 — `applications`: an application on a Central's own address, shown in an app
 *     here with aimeat-embed, and skill node:aimeat-msc-applications; only when a Central is named
 *     (wish-msc-sovellukset-aimeatin-ohjeisiin-k-sikirja-skillit-ja-tiet).
 *   v1.2.0 — 2026-12-12 — `next`: on a Central with people, the AI gets its key with a device code
 *     the person approves (wish-microservices-central-omistajan-kirjautuminen-ilman-api-avai).
 *   v1.1.0 — 2026-12-08 — `stores_first`: memory records, a workspace row space and an app space row
 *     space with this node's limits, and the rule that a limit is answered with these before a
 *     service; the volume criterion and `stay_with_extension` name the row spaces.
 *   v1.0.0 — 2026-11-07 — Initial (wish-mikropalvelu-osaksi-aimeatin-sovelluskehityst-ja-p-syrekiste).
 */

import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { ownerScopeView } from '../../owner-scope/scope-read.js';
import type { OwnerScopeViewer } from '../kb.js';
import type { ContentReader } from '../../classification/reader.js';
import { presentMemory } from '../../classification/present-memory.js';
import { MAX_INDEX_ON } from '../../place/meta-read.js';
import { MAX_APPEND_BATCH } from '../../workspace-rows/row-service.js';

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
    ...(central ? { look_first: LOOK_FIRST, applications: applicationsPart() } : {}),
  };
}

/**
 * What the Central already holds is read before anything new is made there. This node contacts a
 * Central only for an app's extension calls and a service's roles, so it cannot list a person's
 * services and applications: the builder's own connection does.
 */
const LOOK_FIRST = 'Before you suggest or build a service or an application on the Central, look at what it already holds for this person: msc_service_list and msc_app_list there (through your own connection to the Central, or through the person\'s attached MCP server msc with aimeat_mcp_call). Reuse a service that already does the work, and update an application the person already has rather than publishing a second one under another name. This node does not list them: it contacts the Central only for an app, when the app\'s extension calls a service there and to read which roles a service has.';

/**
 * A Central may also publish a whole application on its own address, and an app here may show it.
 * Offered only beside a named Central: a node without one never advertises it.
 */
function applicationsPart(): Record<string, unknown> {
  return {
    what: 'A Central may also publish a whole application: a release package of static files (HTML, JS, CSS, pictures) served as it is on its own address, https://<name>.<the Central\'s application domain>, with no key, listed on that domain. An application may have a backend: a service on the same Central that its /api/ path reaches. An app on this node can show such an application inside itself and, with the person\'s permission, give it their name, an identifier of its own and a small storage area in their own memory.',
    suggest_when: [
      'an application made elsewhere (in an AI chat, a game engine, a Vite or React project) that runs on its own and should keep its own address',
      'an application of many files or a build step, which a single-file app here does not fit',
      'an application that needs its own backend service, published together with it',
      'the person wants the application inside one of their apps here, with their name and their own storage, without giving it a key',
    ],
    check: 'Before you offer it, call msc_whoami on the Central: it answers apps: true only when that Central publishes applications and the person\'s key may use them. Without it, offer a service only. The first publication of an application waits for an admin of that Central to approve it; tell the person.',
    show_in_an_app: 'The library aimeat-embed (/v1/libs/aimeat-embed.js, after aimeat-auth.js): AIMEAT.embed.mount(element, { src, title, height }) frames the application, which connects with connectHost() from its own /_msc/host.js (protocol msc-host/1). It gets hello, identity and data.get/set/list/remove only, with the person\'s permission asked once per application. Storage: one private memory record embed.<application host>, at most 20 items, 256 kB each, 900 kB together. The application\'s app.yaml names the host app\'s origin in frameAncestors, or no page may show it. An app that needs more of this node than that keeps that part in the host app.',
    data_map: 'Record the link in the host app\'s data map (aimeat_datamap_set), so its App Catalog page shows it: one row for the application\'s storage with what "embed.<application host>", where "owner-memory-private" and whereExactly "https://<application host>/" (the application the app shows), and one row per backend service with where "external-service" and whereExactly "<the Central>/s/<service>".',
    next: 'Load skill node:aimeat-msc-applications (aimeat_skill_get) before you build: the fit check, the release package, publishing on the Central, the host app, moving an app\'s data.',
    skill: 'node:aimeat-msc-applications',
  };
}
