/**
 * @file services/component/package-skill-component.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package's `skill` component: the operating guide of one app in the package, carried
 *   as its SKILL.md pack and published in the installer's own skill registry, bound to the installer's
 *   copy of that app.
 *
 *   WHY IT TRAVELS. An app's skill is how anyone's AI learns to operate the app rather than guess at
 *   it (docs/skills-registry.md, app-bound skills). A package carried the apps and left the skills
 *   behind, because a binding names `app:{owner}/{filename}` and the installed copy has another owner
 *   and another filename. So a customer node got the apps it was sold with and an AI that had no
 *   guide for any of them. The binding is rewritten at install time instead, to the name this install
 *   gave the app, which is known before anything registers.
 *
 *   ONLY THE COMPOSER'S OWN SKILLS. Compose copies the caller's user-scope skills bound to the app,
 *   and nothing the caller merely can read: packaging somebody else's guide is a copy of their work
 *   under the composer's name. Node skills are the node's own library and are not copied either.
 *
 *   THE INSTALLER'S OWN SKILL WINS. A skill name is unique in one registry. When the installer already
 *   has a skill of that name that this package did not publish, the component is skipped and named in
 *   the install's warnings, and the install succeeds: overwriting it would destroy the owner's work.
 *   The skill a package publishes carries `fromPackage` (the package group and the installed copy), and
 *   an update replaces, and an uninstall removes, only a skill carrying that copy's tag.
 *
 *   Content: JSON `{ files: { "SKILL.md": "...", "references/x.md": "..." } }` with the paths in a
 *   stable order, so the package's content hash does not change between two composes of one skill.
 *   A skill holding a file stored as base64 (an image; skill-files.ts) adds `encodings: { path:
 *   "base64" }`, and only then, so a skill of text files hashes as it always did.
 *   The component depends on its app and says which one in `meta.skill.bindsTo`.
 *
 *   VISIBLE TO THE PLACE'S MEMBERS. A skill installs as the owner's alone. A component may ask for
 *   more with `meta.skill.visibility: "organism"` and `meta.skill.organism: "<organism key>"`, the key
 *   of an organism its install bundle makes (the key a bundle agent names). The set install shares the
 *   skill with that organism's members once the organism exists (services/install/internal/set-skills.ts), and
 *   the install approval says so (package-capabilities.ts). No other value is honoured, so a package
 *   never makes a skill public, and an update keeps whatever the owner chose since.
 * @structure skillComponentId · skillComponentContent · skillFilesOf · skillEncodingsOf · skillComponentName ·
 *   skillOrganismRequestOf · rebindSkillMd · boundSkillComponents · registerSkillComponent · deleteSkillComponent ·
 *   fetchSkillComponentContent · skillFileTargets
 * @usage
 *   const comps = await boundSkillComponents(storage, ownerGhii, `app:${owner}/${filename}`, filename);
 *   const out = await registerSkillComponent(storage, { config, owner, ownerGaii, ... });
 * @version-history
 *   2026-12-30 — rebindSkillMd reads the frontmatter with utils/read-yaml.ts, within its limits, and leaves
 *     a file whose frontmatter does not parse as it is: the check after it names the fault (it threw; V8-1).
 *   2026-12-30 — A stored manifest is read through readSkillManifest (security review portion 98).
 *   2026-12-28 — Comment only: where an update restores the skill's visibility (security review portion 87).
 *   v1.3.1 — 2026-12-27 — The publish names who installs (`writer`), so a person's own install makes room in
 *     their bin as their other writes do (security review portion 72, item 10; change-prover).
 *   v1.3.0 — 2026-12-14 — skillOrganismRequestOf: a component may ask that its skill be visible to the
 *     members of an organism its set makes (`meta.skill.visibility: "organism"`, `meta.skill.organism`);
 *     the fourth chat walk's C5 (Corp's staff workspace told every member's AI to load skills only the
 *     owner could read; wish-fourth-walk-platform-findings-memory-owner-scope-app-without).
 *   v1.2.1 — 2026-11-21 — SKILL_UNBOUND names meta.skill.bindsTo, the id rule and the package's app
 *     component ids (appdev pitfall publish/hand-written-package-component-shapes). It starts as before.
 *   v1.2.0 — 2026-10-26 — A file stored as base64 travels with its encoding (`encodings`) and installs
 *     as its bytes; the install publishes with `standard: 'warn'`, so a skill written under the rules
 *     before the Agent Skills standard was enforced still installs (wish-agent-skills-standardin-t-ysi-tuki-skill-rekisteriss).
 *   v1.1.0 — 2026-10-02 — A skill named like one of the node's own is left out with a warning, and the
 *     `fromPackage` tag names the package's author and origin node (package sale design, T5).
 *   v1.0.0 — 2026-09-30 — Initial (wish-a-package-carries-the-skills-bound-to-its-apps).
 */
import { isMap } from 'yaml';
import type { AimeatConfig } from '../../config.js';
import type { Storage, ContentLabelTarget } from '../../storage/interface.js';
import { validateSkillFiles, parseSkillMd } from '../skill/md.js';
import { SkillValidationError } from '../skill-record/errors.js';
import { manifestKey, fileKey, MANIFEST_KEY_RE, scopeOwnerGhii } from '../skill/refs.js';
import { publishSkill, deleteSkill, SkillAccessError, type SkillPackageTag } from '../skills.js';
import { readSkillManifest } from '../skill/types.js';
import { skillFileBytes, skillFileEncodings, type SkillFileEncoding } from '../skill/files.js';
import { localAccountName } from '../../utils/gaii.js';
import { memoryTarget } from '../classification/labels.js';
import type { RoomWriter } from '../quota/room.js';
import { YAML_FRONT_MATTER_MAX_BYTES, readYamlDocument } from '../../utils/read-yaml.js';
import { trimEndOf } from '../../utils/trim-end.js';

/** A skill component's id in its package. The name is unique in the composer's registry. */
export const skillComponentId = (name: string): string => `skill-${name}`;

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The component content, paths in code-point order so the same files always hash the same.
 * `encodings` names the files stored as base64 (skill-files.ts); it is written only when one is,
 * so a skill of text files hashes exactly as it did before binary files were kept.
 */
export function skillComponentContent(files: Record<string, string>, encodings: Record<string, SkillFileEncoding> = {}): string {
    const sorted: Record<string, string> = {};
    for (const path of Object.keys(files).sort(byCodePoint)) sorted[path] = files[path];
    const binary: Record<string, SkillFileEncoding> = {};
    for (const path of Object.keys(encodings).filter(p => p in files).sort(byCodePoint)) binary[path] = encodings[path];
    return JSON.stringify(Object.keys(binary).length > 0 ? { files: sorted, encodings: binary } : { files: sorted });
}

/** The component content as JSON, or null when it does not parse. */
function parseComponent(content: string): { files?: unknown; encodings?: unknown } | null {
    try { return JSON.parse(content) as { files?: unknown; encodings?: unknown } | null; }
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
    catch { return null; }
}

/** The files a skill component carries, or null when the content is not that shape. */
export function skillFilesOf(content: string): Record<string, string> | null {
    const files = parseComponent(content)?.files;
    if (!files || typeof files !== 'object' || Array.isArray(files)) return null;
    const out: Record<string, string> = {};
    for (const [path, text] of Object.entries(files as Record<string, unknown>)) {
        if (typeof text !== 'string') return null;
        out[path] = text;
    }
    return typeof out['SKILL.md'] === 'string' ? out : null;
}

/** The files of a skill component stored as base64, path -> encoding; empty for a component of text files. */
export function skillEncodingsOf(content: string): Record<string, SkillFileEncoding> {
    const encodings = parseComponent(content)?.encodings;
    const out: Record<string, SkillFileEncoding> = {};
    if (encodings && typeof encodings === 'object' && !Array.isArray(encodings)) {
        for (const [path, encoding] of Object.entries(encodings as Record<string, unknown>)) if (encoding === 'base64') out[path] = 'base64';
    }
    return out;
}

/** The skill's own name from its SKILL.md frontmatter, which is also its registered name. */
export function skillComponentName(content: string): string | null {
    const files = skillFilesOf(content);
    if (!files) return null;
    try { return parseSkillMd(files['SKILL.md']).frontmatter.name; }
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: not a valid SKILL.md, and registration says why
    catch { return null; }
}

/**
 * What a skill component asks beyond the owner: `{ organism }` when its `meta.skill.visibility` is
 * "organism" (`organism` is `meta.skill.organism`, an organism key of the set, or null to mean the
 * set's only organism), else null. Any other visibility is not honoured: package-validate.ts refuses it
 * at write time, and an install that meets one keeps the skill the owner's alone.
 */
export function skillOrganismRequestOf(meta: unknown): { organism: string | null } | null {
    const skill = (meta as { skill?: { visibility?: unknown; organism?: unknown } } | undefined)?.skill;
    if (!skill || skill.visibility !== 'organism') return null;
    return { organism: typeof skill.organism === 'string' && skill.organism.trim() ? skill.organism.trim() : null };
}

/**
 * SKILL.md with `metadata.binding` set to `binding`, everything else in the frontmatter as written.
 * The binding travels in the file (skills.ts copies it to the manifest), so the file is what changes.
 * A file whose frontmatter does not parse is given back as it is; validateSkillFiles, which both callers
 * run next, refuses it with the reason.
 */
export function rebindSkillMd(skillMd: string, binding: string): string {
    const text = skillMd.charCodeAt(0) === 0xfeff ? skillMd.slice(1) : skillMd;
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    if (!m) return skillMd;
    let doc: ReturnType<typeof readYamlDocument>;
    try { doc = readYamlDocument(m[1], YAML_FRONT_MATTER_MAX_BYTES); }
    // The exception is the answer here: not a valid SKILL.md, and the check of the file says why.
    catch { return skillMd; }
    if (!isMap(doc.contents)) return skillMd;
    if (isMap(doc.get('metadata'))) doc.setIn(['metadata', 'binding'], binding);
    else doc.set('metadata', { binding });
    // lineWidth 0: a long description stays on the line its author wrote it on.
    return `---\n${trimEndOf(doc.toString({ lineWidth: 0 }), '\n')}\n---\n${m[2]}`;
}

/** One skill as it goes into a package, before createPackageGroup computes its hash. */
export interface SkillComponentDraft {
    id: string; type: 'skill'; label: string; content: string; dependencies: string[];
    meta: { skill: { bindsTo: string } };
}

/**
 * The caller's OWN user-scope skills bound exactly to `binding`, as components that depend on the
 * app component `appComponentId`. Read from the caller's own records by key, so a skill somebody
 * else published, or the node's library, is never among them. A skill whose SKILL.md record is
 * missing is left out and named in `unreadable`.
 */
export async function boundSkillComponents(
    storage: Storage, ownerGhii: string, binding: string, appComponentId: string,
): Promise<{ components: SkillComponentDraft[]; unreadable: string[] }> {
    const records = await storage.listMemory(ownerGhii, { prefix: 'skills.', tags: ['skill'] });
    const manifests = records
        .filter(r => MANIFEST_KEY_RE.test(r.key))
        .flatMap(r => readSkillManifest(r) ?? [])
        .filter(v => v.binding === binding)
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const components: SkillComponentDraft[] = [];
    const unreadable: string[] = [];
    for (const manifest of manifests) {
        const files: Record<string, string> = {};
        for (const f of manifest.files ?? []) {
            const rec = await storage.getMemory(ownerGhii, fileKey(manifest.name, f.path));
            if (rec) files[f.path] = String(rec.value);
        }
        if (typeof files['SKILL.md'] !== 'string') { unreadable.push(manifest.name); continue; }
        components.push({
            id: skillComponentId(manifest.name),
            type: 'skill',
            label: manifest.name,
            content: skillComponentContent(files, skillFileEncodings(manifest.files ?? [])),
            dependencies: [appComponentId],
            meta: { skill: { bindsTo: appComponentId } },
        });
    }
    return { components, unreadable };
}

export interface SkillComponentInput {
    config: AimeatConfig;
    owner: string;
    ownerGaii: string;
    publisher: string;
    /** The session that installs, for the storage limit (skills.ts PublishSkillOpts.writer). */
    writer?: RoomWriter;
    content: string;
    meta?: Record<string, unknown>;
    /** The install this skill belongs to, and app component id -> the filename this install gave it. */
    packageContext?: { groupId: string; instanceId: string; appNames: Map<string, string>; author?: string; originNode?: string };
    dryRun?: boolean;
}

/**
 * Publish one skill component in the installer's registry, bound to their copy of its app.
 *
 * `skipped` is the sentence for the install's warnings when the installer already has a skill of
 * that name this package did not publish: that skill is left exactly as it is.
 */
export async function registerSkillComponent(
    storage: Storage, input: SkillComponentInput,
): Promise<{ ok: true; skipped?: string } | { ok: false; error: string }> {
    const ctx = input.packageContext;
    if (!ctx) return { ok: false, error: 'SKILL_NEEDS_PACKAGE: a skill component installs only as part of a package install' };
    const files = skillFilesOf(input.content);
    if (!files) return { ok: false, error: 'INVALID_SKILL: the content must be { "files": { "SKILL.md": "...", ... } }' };
    const bindsTo = (input.meta?.skill as { bindsTo?: unknown } | undefined)?.bindsTo;
    const appFilename = typeof bindsTo === 'string' ? ctx.appNames.get(bindsTo) : undefined;
    if (!appFilename) {
        // The fix in the refusal: which field binds it and which ids would do (appdev pitfall
        // publish/hand-written-package-component-shapes).
        const ids = [...ctx.appNames.keys()];
        return { ok: false, error: `SKILL_UNBOUND: the skill binds to "${typeof bindsTo === 'object' && bindsTo !== null ? 'an object' : String(bindsTo)}", which is not an app this package installs. `
            + 'A skill component names its app in meta.skill.bindsTo, and the value is the id of an app component of the same package '
            + `(an app component's id is its file name, such as "shop.html"). This package's app components: ${ids.length ? ids.map(i => `"${i}"`).join(', ') : 'none'}.` };
    }

    const binding = `app:${input.owner}/${appFilename}`;
    // A file the composer's registry stored as base64 goes back in as its bytes (skill-files.ts).
    const encodings = skillEncodingsOf(input.content);
    const fileMap = new Map<string, string | Buffer>(Object.entries(files).map(([path, value]) => [path, encodings[path] ? skillFileBytes(value, encodings[path]) : value]));
    fileMap.set('SKILL.md', rebindSkillMd(files['SKILL.md'], binding));
    let name: string;
    try { name = validateSkillFiles(fileMap).parsed.frontmatter.name; }
    catch (err) { return { ok: false, error: `${(err as SkillValidationError).code ?? 'INVALID_SKILL'}: ${(err as Error).message}` }; }

    // A skill of the node's own library keeps its name: a bare name resolves the owner's registry
    // first, so a package skill under that name would stand in for the node's skill wherever the
    // owner's AI asks for it (package sale design, T5).
    if (await storage.getMemory(scopeOwnerGhii(input.config, 'node'), manifestKey(name))) {
        return {
            ok: true,
            skipped: `This node has a built-in skill named "${name}", so the package's skill of that name was not installed and the node's skill stays the one your AI reads.`,
        };
    }
    const existing = await storage.getMemory(input.ownerGaii, manifestKey(name));
    const tag = existing ? readSkillManifest(existing)?.fromPackage : undefined;
    if (existing && tag?.groupId !== ctx.groupId) {
        return {
            ok: true,
            skipped: `You already have a skill named "${name}" of your own, so the package's skill of that name was not installed and yours is unchanged.`,
        };
    }
    if (input.dryRun) return { ok: true };

    try {
        await publishSkill(storage, input.config, {
            scope: 'user', owner: input.owner, publisher: input.publisher, files: fileMap, writer: input.writer,
            // A package carries a skill its author may have published under the older rules; the
            // installer gets it with the standard's issues named, never a refused install.
            standard: 'warn',
            // A new skill is the owner's alone; a package update gives it back the visibility the owner gave it (replace-part.ts).
            // One that asks for its organism is shared by the set install once the organism exists
            // (set-skills.ts), never here: the organism is made after the packages.
            ...(existing ? {} : { visibility: 'owner' as const }),
            fromPackage: {
                groupId: ctx.groupId, instanceId: ctx.instanceId,
                ...(ctx.author ? { author: ctx.author } : {}), ...(ctx.originNode ? { originNode: ctx.originNode } : {}),
            },
        });
    } catch (err) {
        if (err instanceof SkillValidationError || err instanceof SkillAccessError) return { ok: false, error: `${err.code}: ${err.message}` };
        throw err;
    }
    return { ok: true };
}

/** Remove the skill `name` only when this package install published it. False otherwise. */
export async function deleteSkillComponent(
    storage: Storage, config: AimeatConfig, name: string, ownerGaii: string, tag: SkillPackageTag,
): Promise<boolean> {
    const existing = await storage.getMemory(ownerGaii, manifestKey(name));
    const own = existing ? readSkillManifest(existing)?.fromPackage : undefined;
    if (!own || own.groupId !== tag.groupId || own.instanceId !== tag.instanceId) return false;
    return deleteSkill(storage, config, 'user', name, { owner: localAccountName(ownerGaii) });
}

/** The installed skill as a component's content, for the hash that tells an owner's edit apart. */
export async function fetchSkillComponentContent(storage: Storage, name: string, ownerGaii: string): Promise<string | null> {
    const record = await storage.getMemory(ownerGaii, manifestKey(name));
    const manifest = record ? readSkillManifest(record) : null;
    if (!manifest) return null;
    const files: Record<string, string> = {};
    for (const f of manifest.files) {
        const rec = await storage.getMemory(ownerGaii, fileKey(name, f.path));
        if (rec) files[f.path] = String(rec.value);
    }
    return skillComponentContent(files, skillFileEncodings(manifest.files));
}

/** The label addresses of the records an installed skill is made of: its manifest and its files. */
export async function skillFileTargets(storage: Storage, name: string, ownerGaii: string): Promise<ContentLabelTarget[]> {
    const manifest = await storage.getMemory(ownerGaii, manifestKey(name));
    if (!manifest) return [];
    return [manifestKey(name), ...(readSkillManifest(manifest)?.files ?? []).map(f => fileKey(name, f.path))]
        .map(k => memoryTarget(ownerGaii, k));
}
