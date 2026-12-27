/**
 * @file src/services/app-space-record/prefixes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The prefix every key and every file of an app's own space is stored under (fence G3:
 *   a scan of another holder's prefix, such as `organism.<id>.w.<ws>.`, never meets an app space row).
 *   A module of its own, imported by memory.ts, files.ts, promote.ts and remove.ts, so remove.ts (which
 *   the app delete imports) reaches nothing that imports the app delete back. The strings themselves
 *   are defined in utils/app-id.ts, where the storage providers read them for the space totals.
 * @structure SPACE_KEY_PREFIX · SPACE_FILE_PREFIX
 * @usage import { SPACE_KEY_PREFIX } from './prefixes.js';
 * @version-history
 *   v1.1.0 — 2026-12-09 — The strings come from utils/app-id.ts, so the storage totals count only the
 *     space's own keys and files by the same prefixes (app space phase 5).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import { APP_SPACE_FILE_PREFIX, APP_SPACE_KEY_PREFIX } from '../../utils/app-id.js';

/** Every key of an app space is stored under this prefix. */
export const SPACE_KEY_PREFIX = APP_SPACE_KEY_PREFIX;
/** Every file of an app space is stored under this prefix. */
export const SPACE_FILE_PREFIX = APP_SPACE_FILE_PREFIX;
