/**
 * @file src/services/config/internal/schema-update-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The settings of the version check (config/update-check.ts): whether it runs, which node or
 *   package mirror it asks, what it tells, and what this node recommends to the nodes that ask it.
 * @structure UPDATE_CHECK_CONFIG_FIELDS
 * @usage Spread into CONFIG_FIELDS (services/config/schema.ts).
 * @version-history
 *   v1.0.1 — 2026-12-30 — A report level the node does not know starts as `off`, an address it cannot use
 *     tells nobody, and the report's text names every field (security review portion 97).
 *   v1.0.0 — 2026-12-29 — node.update_check and node.update_check_source moved from schema.ts;
 *     node.update_check_node, node.update_check_report and node.release_advice are new (node 5.0.0).
 */
import { releaseAdviceProblem, REPORT_LEVELS, type UpdateCheckConfig } from '../../../config/update-check.js';
import type { ConfigFieldShape } from '../field-def.js';
import { oneOf } from '../schema-validators.js';

const isAddress = (v: unknown): boolean => typeof v === 'string' && (v.trim() === '' || /^https?:\/\/\S+$/.test(v.trim()));

export const UPDATE_CHECK_CONFIG_FIELDS: ConfigFieldShape<keyof UpdateCheckConfig>[] = [
  { key: 'updateCheck', dotPath: 'node.update_check', envVar: 'AIMEAT_UPDATE_CHECK', type: 'boolean', validate: v => typeof v === 'boolean', defaultMeans: 'the check asks for a new version, and nothing is told until the value is corrected', immutable: false, description: 'Ask for a newer AIMEAT when the node starts and once a day, and show operators a notice in the header when there is one. Off: nobody is asked, nothing is told and no notice appears. When the node starts with a value that is neither true nor false, the check asks and tells nothing' },
  { key: 'updateCheckNode', dotPath: 'node.update_check_node', envVar: 'AIMEAT_UPDATE_CHECK_NODE', type: 'string', validate: isAddress, defaultMeans: 'it is asked for the newest version, and nothing is told until the value is corrected', immutable: false, description: 'The AIMEAT server the version check asks for the newest published version. Default https://aimeat.io. Empty: this node reads registry.npmjs.org and unpkg.com itself. When the node starts with a value that is no address, https://aimeat.io is asked and nothing is told' },
  { key: 'updateCheckReport', dotPath: 'node.update_check_report', envVar: 'AIMEAT_UPDATE_CHECK_REPORT', type: 'string', ...oneOf(...REPORT_LEVELS), refusedAs: { value: 'off', why: 'a level the node does not know sends nothing' }, immutable: false, description: 'What the version check tells about this node. `basic`: how the node is set up (version, Node.js major version, mode, type, security profile, database kind, federation role, installation method, operating system), and once a day also that this is its first report of the day, week, month or ever, and the version it ran at its last report when that was another one. `usage` (default): the same, and once a day size classes of the accounts and agents, the optional features that are on, and which AIMEAT tools were used and which failed. `off`: nothing. When the node starts with any other word, it runs on `off`. No level sends names, addresses, identifiers or content' },
  { key: 'updateCheckSource', dotPath: 'node.update_check_source', envVar: 'AIMEAT_UPDATE_CHECK_SOURCE', type: 'string', validate: isAddress, defaultMeans: 'the AIMEAT server is asked, and nothing is told until the value is corrected', immutable: false, description: 'A package mirror the version check asks in place of the AIMEAT server, for a node that reaches only the mirror. A mirror is told nothing. When the node starts with a value that is no address, the AIMEAT server is asked and is told nothing' },
  { key: 'releaseAdvice', dotPath: 'node.release_advice', envVar: 'AIMEAT_RELEASE_ADVICE', type: 'object', jsonList: true, validate: v => releaseAdviceProblem(v) === null, refusalFor: releaseAdviceProblem, immutable: false, description: 'What this node recommends to the AIMEATs that ask it for a new version: a JSON list of at most 20 {below, modes, text}. A node that runs a version below `below`, in one of `modes` (all when absent), shows `text` ({en, fi, es}, `en` required) to its operator' },
];
