/**
 * @file src/services/extension/component-content.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content of a package's extension component, read once for every reader: the
 *   registrar that installs it, the install's config plan and capabilities, and the write's dry run.
 *   The content is JSON `{ manifest, scripts, shared? }`, or the manifest text itself.
 *
 *   SHARED CODE. The extension sandbox runs one file per action, so an extension whose actions share
 *   an engine used to carry that engine once in every script: an 18 MB package for 72 actions. A
 *   component may carry the common code once as `shared`, and every reader here gets each script with
 *   `shared` put before it, so the installed extension is the same as if every script had held it
 *   (app catalogue plan, B10). The per-script size limit applies to the joined script.
 * @structure ExtensionParts · MAX_SHARED_BYTES · extensionPartsOf(content) · appRefOf(value)
 * @usage const { manifest, scripts } = extensionPartsOf(component.content);
 * @version-history
 *   2026-12-29 — appRefOf moved here unchanged from packages/compose/package-config.ts, for the reader of
 *     a package part's own config (./package-part-config.ts).
 *   v1.0.0 — 2026-12-03 — Initial: the five copies of this parse in one place, and `shared` (B10).
 */

export interface ExtensionParts {
    manifest?: string;
    scripts?: Record<string, string>;
    /** Set when `shared` was not a text or was larger than MAX_SHARED_BYTES; the scripts are then left as they are. */
    sharedProblem?: string;
}

/** The largest shared code a component may carry, the size of one script limit times two. */
export const MAX_SHARED_BYTES = 512 * 1024;

/** An extension component's content, with `shared` put before each script. */
export function extensionPartsOf(content: string): ExtensionParts {
    let parsed: { manifest?: string; scripts?: Record<string, string>; shared?: unknown } | null;
    try { parsed = JSON.parse(content) as typeof parsed; }
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the content is the manifest text itself
    catch { parsed = { manifest: content }; }
    if (!parsed || typeof parsed !== 'object') return { manifest: content };
    const { shared, ...rest } = parsed;
    if (shared === undefined || shared === '') return rest;
    if (typeof shared !== 'string') return { ...rest, sharedProblem: '`shared` is the common code as one text.' };
    if (Buffer.byteLength(shared, 'utf8') > MAX_SHARED_BYTES) {
        return { ...rest, sharedProblem: `\`shared\` is ${(Buffer.byteLength(shared, 'utf8') / 1024).toFixed(0)} kB, over ${MAX_SHARED_BYTES / 1024} kB.` };
    }
    const scripts: Record<string, string> = {};
    for (const [name, code] of Object.entries(rest.scripts ?? {})) scripts[name] = `${shared}\n${code}`;
    return { ...rest, scripts };
}

/**
 * A setting value that names an app of the same package, `{ "$app": "<component id>" }`: the app's
 * installed name is not known when the package is built, so the install writes it
 * (`<installer>/<registered name>`, the owner/file form an app reference takes). The component id, or null.
 */
export function appRefOf(v: unknown): string | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const keys = Object.keys(v);
    const id = (v as { $app?: unknown }).$app;
    return keys.length === 1 && typeof id === 'string' && id ? id : null;
}
