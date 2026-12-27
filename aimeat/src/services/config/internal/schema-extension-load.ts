/**
 * @file src/services/config/internal/schema-extension-load.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Config-tab rows for the operator's limits on extension load (config/extension-load.ts):
 *   the answer bytes one run's ctx.fetch calls may hold in flight together, the bytes one extension
 *   namespace may hold, the instances one extension may have and the ctx.email messages one account's
 *   extensions may send in an hour, and the request-driven runs in progress at once, on the node and
 *   per account. Under the `extensions`
 *   group of the Config tab. Stored in the database and read on every use, so a saved value applies
 *   to the next run; 0 is "no limit" on every row of a number.
 * @structure EXTENSION_LOAD_CONFIG_FIELDS
 * @version-history
 *   2026-12-25 — extensions.run_slots says that a run past it waits its turn first.
 *   2026-12-25 — extensions.component_names: shared or own names for new extensions and cortexes.
 *   v1.4.0 — 2026-12-26 — extensions.person_max_keys and extensions.person_max_kb (ctx.person).
 *   v1.3.0 — 2026-10-25 — extensions.run_slots and extensions.run_slots_per_account (secaudit2026oct22, lead 817).
 *   v1.2.0 — 2026-10-25 — extensions.email_per_hour (secaudit2026oct22, lead 325).
 *   v1.1.0 — 2026-10-25 — extensions.namespace_max_mb and extensions.max_instances (secaudit2026oct22, lead 750).
 *   v1.0.0 — 2026-10-25 — Initial: extensions.fetch_inflight_mb (secaudit2026oct22, lead 782).
 */
// Typed by the keys alone, not AimeatConfig, which would close an import cycle through
// config-types.ts; config-schema.ts checks each key against AimeatConfig where it spreads the rows.
import type { ConfigFieldShape } from '../field-def.js';
import { oneOf } from '../schema-validators.js';
import { COMPONENT_NAMING_VALUES } from '../../../config/extension-load.js';

const whole = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0;

type ExtensionLoadKey = 'extensionFetchInflightMb' | 'extensionNamespaceMaxMb' | 'extensionMaxInstances' | 'extensionEmailPerHour'
  | 'extensionRunSlots' | 'extensionRunSlotsPerAccount' | 'extensionComponentNames'
  | 'extensionPersonMaxKeys' | 'extensionPersonMaxKb';

export const EXTENSION_LOAD_CONFIG_FIELDS: ConfigFieldShape<ExtensionLoadKey>[] = [
  { key: 'extensionFetchInflightMb', dotPath: 'extensions.fetch_inflight_mb', envVar: 'AIMEAT_EXT_FETCH_INFLIGHT_MB', type: 'number', validate: whole, immutable: false, description: 'Most answer data one extension run\'s fetches may hold at the same time, in megabytes; a fetch past it waits for an earlier one to finish (default 128, 0 is no limit)', range: '0-4096' },
  // Separate from the owner's own memory limits (quota.memory_mb): an extension's namespace belongs to
  // the extension, not to a person (Jouni, 2026-10-25).
  { key: 'extensionNamespaceMaxMb', dotPath: 'extensions.namespace_max_mb', envVar: 'AIMEAT_EXT_NAMESPACE_MAX_MB', type: 'number', validate: whole, immutable: false, description: 'Most data one extension\'s memory may hold, in megabytes, each copy of an extension counted on its own. Past it a new key is refused and an existing key is still updated. Separate from people\'s own memory limits (default 0, no limit)', range: '0-100000' },
  { key: 'extensionMaxInstances', dotPath: 'extensions.max_instances', envVar: 'AIMEAT_EXT_MAX_INSTANCES', type: 'number', validate: whole, immutable: false, description: 'Most copies (instances) one extension may have; past it a new copy is refused (default 0, no limit)', range: '0-10000' },
  // A fair or an expo may need far more than the default; the operator raises it or sets 0 (Jouni, 2026-10-25).
  { key: 'extensionEmailPerHour', dotPath: 'extensions.email_per_hour', envVar: 'AIMEAT_EXT_EMAIL_PER_HOUR', type: 'number', validate: whole, immutable: false, description: 'Most emails one account\'s extensions may send in an hour through ctx.email, all its extensions together; past it a send is refused until the hour turns (default 200, 0 is no limit)', range: '0-1000000' },
  // The scheduler keeps its own two-slot pool (scheduler.ts); these bound the runs a request starts.
  { key: 'extensionRunSlots', dotPath: 'extensions.run_slots', envVar: 'AIMEAT_EXT_RUN_SLOTS', type: 'number', validate: whole, immutable: false, description: 'Extension runs started by a request (a call, an agent, a visitor) that may be in progress on this node at once; a run past it waits its turn for up to 10 seconds, the account with the fewest runs first, and is then answered "busy, try again" (503 with Retry-After) (default 64, 0 is no limit)', range: '0-100000' },
  { key: 'extensionRunSlotsPerAccount', dotPath: 'extensions.run_slots_per_account', envVar: 'AIMEAT_EXT_RUN_SLOTS_PER_ACCOUNT', type: 'number', validate: whole, immutable: false, description: 'How many of those runs one account, with its agents and apps, may have in progress at once; visitors without an account count per address (default 16, 0 is no limit)', range: '0-100000' },
  { key: 'extensionComponentNames', dotPath: 'extensions.component_names', envVar: 'AIMEAT_EXT_COMPONENT_NAMES', type: 'string', ...oneOf(...COMPONENT_NAMING_VALUES), immutable: false, description: 'Under which name a new extension or cortex is stored: shared (the plain name when it is free, else under the installer\'s own name) or own (plain names belong to the operator, everyone else\'s install is always under their own name). An installed one never changes its name' },
  { key: 'extensionPersonMaxKeys', dotPath: 'extensions.person_max_keys', envVar: 'AIMEAT_EXT_PERSON_MAX_KEYS', type: 'number', validate: whole, immutable: false, description: 'Most records one extension may keep about one person in that person\'s own memory; past it a new record is refused and an existing one is still updated. They count inside the person\'s own memory limit too (default 200, 0 is no limit)', range: '0-100000' },
  { key: 'extensionPersonMaxKb', dotPath: 'extensions.person_max_kb', envVar: 'AIMEAT_EXT_PERSON_MAX_KB', type: 'number', validate: whole, immutable: false, description: 'Most data one extension may keep about one person in that person\'s own memory, in kilobytes; past it a write that makes it larger is refused. It counts inside the person\'s own memory limit too (default 1024, 0 is no limit)', range: '0-1000000' },
];
