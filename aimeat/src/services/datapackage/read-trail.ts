/**
 * @file src/services/datapackage/read-trail.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may read what one extension run read. A data product's extension source copies the
 *   run's answer, and the answer arrives by value, so the node cannot tell which read a row came from.
 *   The label trail (../datapackage/label-trail.ts) keeps the classification labels of the reads; this
 *   trail keeps their audience: the visibility of each memory record, stored file and data package the
 *   run read through ctx, and the workspace of each row. The narrowest of them is the widest audience
 *   the answer may be published at (../dataproduct/internal/sources-io.ts readExtensionSource).
 *
 *   KEPT. One entry per distinct visibility and per workspace, with the first address read at it, so a
 *   run that pages through a large space holds a bounded list and a refusal can name what was read.
 *
 *   NOT KEPT. An answer of ctx.fetch, and the extension's own configuration: the node does not know who
 *   may read an outside service's answer. The owner decides that when they choose the audience.
 * @structure RunRead · ReadTrail · makeReadTrail
 * @usage
 *   const reads = makeReadTrail();
 *   reads.stored(record.visibility, `${owner}/${key}`);
 *   for (const r of reads.list()) …
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial: an extension source was public material whatever its action read.
 */

/** One audience the run read at: a stored item's visibility, or the workspace its rows sit in. */
export type RunRead =
    | { kind: 'stored'; visibility: string; address: string }
    | { kind: 'workspace'; organismId: string; ws: string; address: string };

export interface ReadTrail {
    /** A memory record, a stored file or a data package the run read. */
    stored(visibility: string | undefined, address: string): void;
    /** Rows of a workspace the run read. */
    workspace(organismId: string, ws: string, space: string): void;
    /** What the run read, one entry per visibility and per workspace. */
    list(): RunRead[];
}

export function makeReadTrail(): ReadTrail {
    const seen = new Map<string, RunRead>();
    const keep = (key: string, read: RunRead): void => { if (!seen.has(key)) seen.set(key, read); };
    return {
        stored(visibility, address) {
            const v = visibility ?? 'private';
            keep(`stored\u0000${v}`, { kind: 'stored', visibility: v, address });
        },
        workspace(organismId, ws, space) {
            keep(`workspace\u0000${organismId}\u0000${ws}`, { kind: 'workspace', organismId, ws, address: `organism:${organismId}/${ws}/${space}` });
        },
        list: () => [...seen.values()],
    };
}
