/**
 * @file address-pattern.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pattern an extension address has.
 * @structure EXT_ADDRESS_PATTERN
 * @usage import { EXT_ADDRESS_PATTERN } from '../extension-record/address-pattern.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from extension/manifest.ts unchanged (folder boundaries, phase 4).
 */

/**
 * An extension's address: the name, or `<owner>/<name>`, which is how an install is stored since
 * names live in the owner's namespace (services/component-address/address.ts). The slash is the one
 * separator the address adds; `.` and `:` stay out, so the memory namespace keeps its meaning.
 */
export const EXT_ADDRESS_PATTERN = /^(?:[a-z0-9][a-z0-9-]{0,62}[a-z0-9]\/)?[a-z0-9][a-z0-9-]{1,126}[a-z0-9]$/;
