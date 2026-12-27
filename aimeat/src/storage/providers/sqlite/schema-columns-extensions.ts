/**
 * @file sqlite/schema-columns-extensions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Added columns for existing SQLite databases that an extension's run reads:
 *   extension_instances.createdByAgent/.translations, and the secrets vault's hosts and hostBinding,
 *   which ctx.fetch reads to decide where a secret may go. Called by initializeSchema at the point
 *   where these ALTERs always ran.
 * @version-history
 *   v1.4.0 — 2026-12-25 — cortex_extensions.partsFollowVisibility and actions.visibility: what a private
 *     cortex makes is its account's alone (services/cortex/parts.ts). Mirrors Postgres migration 0190.
 *   2026-12-25 — extensions.nameSince and cortex_extensions.nameSince. Mirrors Postgres migration 0189.
 *   v1.3.0 — 2026-10-21 — secrets.approvals: the first uses the owner allowed or has yet to answer.
 *     Mirrors Postgres migration 0110.
 *   v1.2.0 — 2026-10-20 —extensions.unattendedReadAuthority: the owner's choice of that reach, NULL
 *     meaning their own, which is every node's current behaviour (Jouni, 2026-10-20).
 *   v1.1.0 — 2026-10-20 — extensions.installedByPrincipal: which PRINCIPAL last wrote the extension's
 *     code, so an unattended run judges its file reads against that principal and not against the
 *     account name (secaudit 2026-10, extension-system-run:files-read-as-owner-ghii). Mirrors
 *     Postgres migration 0108.
 *   v1.0.0 — 2026-10-09 — Moved out of schema.ts unchanged (max-file-lines), plus secrets.hostBinding:
 *     who bound a secret to its host, and how (mirrors Postgres migration 0099; secrets audit
 *     2026-10-09, item 10).
 */
import type { SafeAddColumn } from './schema-columns-scheduler.js';

export function applyExtensionColumns(safeAddColumn: SafeAddColumn): void {
  // An extension instance's per-locale overrides and the agent that created it. The
  // deserializer has read both since they were added to the record; the table had neither
  // column and the INSERT and UPDATE wrote neither, while updateExtensionInstance returned
  // `{...existing, ...updates}` -- so a PUT answered 200 with the translations echoed back and
  // the next GET served nothing. Review item 5.4, 2026-09-06.
  safeAddColumn('extension_instances', 'createdByAgent', 'TEXT');
  safeAddColumn('extension_instances', 'translations', 'TEXT');

  // The principal that last wrote the extension's code: a bare account name or the account's GHII
  // for the account holder in person, `agent#owner@node` for an agent. `installedBy` beside it is
  // the bare ACCOUNT name and cannot tell the two apart, which is what let an unattended run read
  // the owner's private files for an extension an agent installed. Mirrors Postgres 0108.
  safeAddColumn('extensions', 'installedByPrincipal', 'TEXT');

  // Whose reach an unattended read is judged against: NULL (the owner's own, every node's current
  // behaviour) or 'installer'. NULL is the default, so this column changes nothing on its own, and
  // only the account holder in person can write it. Mirrors Postgres 0109.
  safeAddColumn('extensions', 'unattendedReadAuthority', 'TEXT');

  // What a cortex's activation makes takes the cortex's visibility (1), and an action a private cortex
  // made ('private'). NULL on every row from before, which is how each behaved. Mirrors Postgres 0190.
  safeAddColumn('cortex_extensions', 'partsFollowVisibility', 'INTEGER');
  safeAddColumn('actions', 'visibility', 'TEXT');
  // When a record took its name: NULL on every record stored before the column, which is what keeps a
  // plain name in older code reaching the record it reached (services/component-address/address.ts). Mirrors
  // Postgres 0189.
  safeAddColumn('extensions', 'nameSince', 'TEXT');
  safeAddColumn('cortex_extensions', 'nameSince', 'TEXT');
  // The same date of an uninstalled record, for its reinstall. Mirrors Postgres 0191.
  safeAddColumn('released_component_names', 'nameSince', 'TEXT');

  // The hosts a vault secret may be sent to, bound at its first use. Mirrors Postgres 0078.
  safeAddColumn('secrets', 'hosts', "TEXT NOT NULL DEFAULT '[]'");
  // Who bound it and how: the owner setting the host, or the principal and extension of its first
  // use. JSON, null until bound. Mirrors Postgres 0099.
  safeAddColumn('secrets', 'hostBinding', 'TEXT');
  // Which extensions the owner allowed to send the secret to which host, and the requests waiting
  // for an answer. JSON list, '[]' when none. Mirrors Postgres 0110.
  safeAddColumn('secrets', 'approvals', "TEXT NOT NULL DEFAULT '[]'");
}
