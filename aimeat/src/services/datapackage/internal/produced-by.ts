/**
 * @file src/services/datapackage/internal/produced-by.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who produced a data package version (ProducedBy), and whether a publish by that
 *   producer brings a withdrawn package back (restoresWithdrawn). Moved out of ./store.ts unchanged,
 *   which re-exports both, so every importer reads them where it did.
 * @structure ProducedBy · restoresWithdrawn
 * @usage import { type ProducedBy, restoresWithdrawn } from '../store.js';
 * @version-history
 *   v1.0.0 — 2026-12-15 — Moved from ./store.ts by pure extraction, to keep that file under the
 *     800-line limit (F-13af3a5d43).
 */
import type { Descriptor } from '../../datapackage-record/contract.js';

/** Who produced this version. Every road knows it; none of them may make it up. */
export interface ProducedBy {
    /** The exact principal: an owner GHII, an agent GAII, or the owner on an unattended road. */
    gaii: string;
    kind: Descriptor['aimeat']['producer']['kind'];
    ref?: string;
    schedule?: string;
    run?: string;
    /** `owner/filename` of the app whose grant published (the token's own app id). Not stored: it
     *  links the publish to the app's data map (./personal-guard.ts). */
    app?: string;
    /** The extension whose action published. Not stored, for the same check. */
    extension?: string;
    /** No person asked for this publish now: a data product run that a schedule or a source change
     *  fired, or that an app started. Not stored; it decides whether a withdrawn package comes back. */
    unattended?: boolean;
    /** The columns a data product run includes that a source's data map marks personal. Not stored:
     *  the personal-data check reads it (./personal-guard.ts). */
    personalColumns?: readonly string[];
}

/**
 * Does this publish bring a withdrawn package back? Only one a person asked for now: the owner, or an
 * agent or ecosystem app acting with the owner's rights, publishing by hand or running a data product
 * by hand. A scheduled or on-change product run, an extension, a workflow step and an app do not: they
 * act on their own, and the owner took the package down (F-70b50d77ab, F-36e7ad6604).
 */
export function restoresWithdrawn(p: Pick<ProducedBy, 'kind' | 'app' | 'extension' | 'unattended'>): boolean {
    if (p.app || p.extension || p.unattended) return false;
    return p.kind === 'manual' || p.kind === 'agent' || p.kind === 'dataproduct';
}
