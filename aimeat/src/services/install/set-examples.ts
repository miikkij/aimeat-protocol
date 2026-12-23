/**
 * @file src/services/install/set-examples.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The example rows a package's install bundle brings into a workspace it makes, and what a
 *   bundle will make, as a list a person and their AI read before the install.
 *
 *   WHY EXAMPLE ROWS. A workspace made empty tells a small business owner nothing about what belongs
 *   in it. A bundle workspace may carry `rows` (set-spec.ts): a few rows per row space that show the
 *   shape, which the person's AI then replaces with the person's own details (skill
 *   aimeat-package-fill). They are written once, when the install makes the workspace, by the same
 *   service every row write goes through (workspace-rows/row-service.ts appendRows), as the owner: so
 *   the space's schema, the row size limit and the organism's quota hold for a package's rows as for
 *   anybody's.
 *
 *   AN EXAMPLE IS KNOWN BY ITS ID AND ITS CONTENT. The install record keeps `{ id, hash }` per example
 *   row. A row that still has that id and that content is an example. A row with another id, or with
 *   that id and other content, is the person's own: nothing removes it without the person's word
 *   (set-remove.ts), and the page counts it as theirs (set-view.ts).
 * @structure ExampleRowRef · ExampleRows · rowHash() · spaceLabelsOf() · bundleSpaces() · exampleRowProblems() ·
 *   writeExampleRows() · BundlePlace · placesOfComponents() · placesOfBundle()
 * @usage
 *   const refs = await writeExampleRows(deps, owner, orgId, wsId, ws);   // after provisionWorkspace
 * @version-history
 *   v1.1.0 — 2026-12-23 — placesOfComponents takes the reader's language, so what a person sees before
 *     an install is named as the install will name it (set-texts.ts).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 11).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Locale } from '../../i18n.js';
import type { Storage } from '../../storage/interface.js';
import { bundleOfComponents, type InstallBundle, type BundleWorkspace } from './set-spec.js';
import { bundleInLanguage } from './set-texts.js';
import { appendRows, WorkspaceRowError } from '../workspace-rows/row-service.js';
import { resolveRowSpace, type RowObjectType } from '../workspace-rows/row-space.js';
import { stableStringify } from '../../utils/stable-json.js';

/** One example row the install wrote: its id in the space and the hash of the content it had. */
export interface ExampleRowRef { id: string; hash: string }
/** The example rows of one workspace, by the namespace of the space they were written to. */
export type ExampleRows = Record<string, ExampleRowRef[]>;

/** The hash a row's content is known by. Key order does not count: PostgreSQL jsonb does not keep it. */
export function rowHash(body: unknown): string {
    return createHash('sha256').update(stableStringify(body ?? {})).digest('hex');
}

/** What kind of space an object type of a manifest is, in the three words a person meets. */
export type SpaceKind = 'rows' | 'records' | 'documents';

/**
 * A space's name as a person reads it, per language, from the manifest's `i18n` block
 * (`i18n.<lang>["type.<space name>"]`, the block data/shape-labels.ts writes for a shaped workspace).
 * Undefined when the manifest names none, and the page then shows the space's own name.
 */
export function spaceLabelsOf(manifest: unknown, spaceName: string): Record<string, string> | undefined {
    const i18n = manifest && typeof manifest === 'object' ? (manifest as { i18n?: unknown }).i18n : undefined;
    if (!i18n || typeof i18n !== 'object') return undefined;
    const out: Record<string, string> = {};
    for (const lang of ['en', 'fi', 'es']) {
        const words = (i18n as Record<string, unknown>)[lang];
        const label = words && typeof words === 'object' ? (words as Record<string, unknown>)[`type.${spaceName}`] : undefined;
        if (typeof label === 'string' && label.trim()) out[lang] = label.trim().slice(0, 80);
    }
    return Object.keys(out).length ? out : undefined;
}

/** The spaces a bundle workspace's manifest declares: name, namespace, kind and the labels it gives them. */
export function bundleSpaces(ws: BundleWorkspace): Array<{ name: string; namespace: string; kind: SpaceKind; labels?: Record<string, string> }> {
    const types = Array.isArray(ws.manifest.objectTypes) ? ws.manifest.objectTypes as Array<Record<string, unknown>> : [];
    return types.filter(t => t && typeof t === 'object').map(t => {
        const name = typeof t.name === 'string' ? t.name : '';
        const namespace = typeof t.namespace === 'string' ? t.namespace : name;
        const kind: SpaceKind = t.backing === 'rows' ? 'rows' : (t.mode === 'document' || t.kind === 'document') ? 'documents' : 'records';
        const labels = spaceLabelsOf(ws.manifest, name);
        return { name: name || namespace, namespace, kind, ...(labels ? { labels } : {}) };
    });
}

/**
 * Why a workspace's example rows could not be written, asked before anything is made: a space the
 * manifest does not have, or one that is not a row space. Empty when every space is one.
 */
export function exampleRowProblems(orgKey: string, ws: BundleWorkspace): string[] {
    const problems: string[] = [];
    const types = (Array.isArray(ws.manifest.objectTypes) ? ws.manifest.objectTypes : []) as RowObjectType[];
    for (const space of Object.keys(ws.rows ?? {})) {
        try { resolveRowSpace(types, space); } catch (err) {
            if (!(err instanceof WorkspaceRowError)) throw err;
            problems.push(`Workspace "${orgKey}/${ws.key}": example rows for "${space}": ${err.message}`);
        }
    }
    return problems;
}

/**
 * Write a new workspace's example rows, as its owner in person, and answer what was written. Called
 * once, right after the workspace is made; a workspace an earlier install made is never given them
 * again, so a row the person deleted stays deleted.
 */
export async function writeExampleRows(
    deps: { storage: Storage; config: AimeatConfig }, owner: string, organismId: string, wsId: string, ws: BundleWorkspace,
): Promise<ExampleRows> {
    const ownerGhii = `${owner}@${deps.config.nodeId}`;
    const caller = { principal: ownerGhii, identity: ownerGhii, owner, roles: ['owner'], scopes: [] as string[] };
    const written: ExampleRows = {};
    for (const [space, rows] of Object.entries(ws.rows ?? {})) {
        if (!rows.length) continue;
        const out = await appendRows(deps, caller, { organismId, wsId, space, rows: rows.map(r => ({ rowId: r.id, body: r.body })) });
        written[out.namespace] = [...(written[out.namespace] ?? []), ...rows.map(r => ({ id: r.id, hash: rowHash(r.body) }))];
    }
    return written;
}

/** What a bundle makes for the person who installs it: each shared place with its workspaces and their spaces. */
export interface BundlePlace {
    key: string;
    name: string;
    description?: string;
    workspaces: Array<{
        key: string;
        name: string;
        /** `labels`: the space's name per language (en, fi, es), when the manifest gives one. */
        spaces: Array<{ name: string; kind: SpaceKind; example_rows: number; labels?: Record<string, string> }>;
        example_rows: number;
    }>;
}

/**
 * The places a package's install makes, from its parts: empty for a package with no install bundle,
 * and for a bundle that does not parse (the install refuses that one with its own reason). `lang` is the
 * language of the reader's account (set-texts.ts ownerLanguage), the one an install would write in.
 */
export function placesOfComponents(components: Array<{ type: string; content: string }> | undefined, lang: Locale = 'en'): BundlePlace[] {
    const parsed = bundleOfComponents(components ?? []);
    return parsed?.ok ? placesOfBundle(bundleInLanguage(parsed.value, lang)) : [];
}

/** The places of a bundle, read from the bundle alone: what an install will make, before it makes anything. */
export function placesOfBundle(bundle: InstallBundle): BundlePlace[] {
    return bundle.organisms.map(org => ({
        key: org.key, name: org.name, ...(org.description ? { description: org.description } : {}),
        workspaces: org.workspaces.map(ws => {
            const rowsOf = (s: { name: string; namespace: string }): number => (ws.rows?.[s.name] ?? ws.rows?.[s.namespace] ?? []).length;
            const spaces = bundleSpaces(ws).map(s => ({ name: s.name, kind: s.kind, example_rows: rowsOf(s), ...(s.labels ? { labels: s.labels } : {}) }));
            return { key: ws.key, name: ws.name, spaces, example_rows: spaces.reduce((n, s) => n + s.example_rows, 0) };
        }),
    }));
}
