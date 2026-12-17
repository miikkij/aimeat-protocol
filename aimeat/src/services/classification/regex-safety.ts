/**
 * @file src/services/classification/regex-safety.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The classification family's name for utils/regex-safety.ts, where the regular
 *   expression safety check lives since 2026-12-17: utils/schema-pattern.ts runs every JSON schema
 *   pattern through it, and importing it from this family made an import cycle through the family's
 *   index. The family's own files and its index keep importing it from here.
 * @structure re-export of utils/regex-safety.ts
 * @usage import { unsafeRegexReason, testWithin } from './regex-safety.js';
 * @version-history
 *   2026-12-17 — The code moved to utils/regex-safety.ts unchanged; this file re-exports it
 *     (security review portion 25).
 */
export * from '../../utils/regex-safety.js';
