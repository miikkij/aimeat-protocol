/**
 * @file site-owner.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The identity the front page's files are stored under, and the refusal its functions
 *     throw.
 * @structure SITE_OWNER_GAII · MIRROR_COPY_TAG · SiteError
 * @usage import { SITE_OWNER_GAII } from '../site-record/site-owner.js';
 * @version-history
 *   v1.1.0 — 2026-12-31 — MIRROR_COPY_TAG.
 *   v1.0.0 — 2026-12-27 — Moved from site/site.ts unchanged (folder boundaries, phase 4).
 */

/**
 * System owner GAII used for site template storage, and for every other piece of node-level content
 * that belongs to nobody in particular: the `portal/*` records, the email templates, and the surface
 * layouts. Exported because the surface-layout service stores under the same pseudo-owner and a
 * second copy of the string is a second thing to keep in step.
 */
export const SITE_OWNER_GAII = '__site__';

/** On every record and file a mirror's round stores, so that only a copy is removed with what the origin removed. */
export const MIRROR_COPY_TAG = 'mirror-copy';

export class SiteError extends Error {
    constructor(
        public readonly code: string,
        message: string,
        public readonly httpStatus: number,
    ) {
        super(message);
        this.name = 'SiteError';
    }
}
