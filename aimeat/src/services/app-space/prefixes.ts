/**
 * @file src/services/app-space/prefixes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The prefix every key and every file of an app's own space is stored under (fence G3:
 *   a scan of another holder's prefix, such as `organism.<id>.w.<ws>.`, never meets an app space row).
 *   A module of its own, imported by memory.ts, files.ts, promote.ts and remove.ts, so remove.ts (which
 *   the app delete imports) reaches nothing that imports the app delete back.
 * @structure SPACE_KEY_PREFIX · SPACE_FILE_PREFIX
 * @usage import { SPACE_KEY_PREFIX } from './prefixes.js';
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */

/** Every key of an app space is stored under this prefix. */
export const SPACE_KEY_PREFIX = 'appspace.';
/** Every file of an app space is stored under this prefix. */
export const SPACE_FILE_PREFIX = 'appspace/';
