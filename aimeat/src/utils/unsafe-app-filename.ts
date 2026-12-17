/**
 * @file src/utils/unsafe-app-filename.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The path traversal test of an app's filename segment (defence in depth: an app's
 *   filename is one path segment, and its files are read under keys built from it). The app read, the
 *   screenshot read, the icon read and the icon store asked it as four copies of the same lines, and
 *   each copy's decodeURIComponent threw on a malformed escape, which answered 500. A name that does
 *   not decode is unsafe here, so it answers the 400 every other bad name gets.
 * @structure unsafeAppFilename(filename)
 * @usage if (unsafeAppFilename(filename)) return res.status(400).json(error(nodeId, 'INVALID_FILENAME', '…'));
 * @version-history
 *   2026-12-16 — Initial: the four copies in routes/apps/read.ts (two), routes/apps/icon.ts and
 *     services/app/icon-store.ts call it (security review portion 22, remark 1).
 */

import { logger } from './logger.js';

/** True when the filename segment is not one safe path segment, or does not decode. */
export function unsafeAppFilename(filename: string): boolean {
    let decoded: string;
    try {
        decoded = decodeURIComponent(filename);
    } catch (err) {
        // The failure is the answer: a name that does not decode is unsafe, and the caller refuses it with 400.
        logger.debug('unsafeAppFilename: the name does not decode', { error: String(err) });
        return true;
    }
    return decoded.includes('..') || decoded.includes('/') || decoded.includes('\\')
        || decoded.includes('%2f') || decoded.includes('%2F')
        || decoded.includes('%5c') || decoded.includes('%5C')
        || decoded.includes('\0');
}
