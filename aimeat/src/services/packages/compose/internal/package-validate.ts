/**
 * @file services/packages/compose/internal/package-validate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content checks a package write runs before anything is stored, so a package the
 *   install would refuse is refused where its author writes it, and a dry run lists the same problems
 *   without writing (aimeat-apps bundles/RELEASE.md, request V1).
 *
 *   WHY AT WRITE TIME. A package write accepted any component: a component of type "bogus" was
 *   stored with 201, and the first code that read the content was the install on a customer's node.
 *   Every check here calls the function the install or the registrar calls, the way it calls it, so
 *   the write and the install cannot disagree on what is valid.
 *
 *   ALL PROBLEMS, NEVER THE FIRST. The list is the answer of a dry run, and an author who fixes one
 *   problem per round trip would need as many round trips as there are problems. Each problem names
 *   the component id it is about.
 *
 *   WHAT IS NOT CHECKED HERE, and why: anything that depends on the account that installs
 *   (a record the installer already holds, the installer's schema locks, their app quota, an
 *   extension's `expects` on the installing node). Those answers differ per installer, so the install
 *   keeps them. A cortex manifest is read as the registrar reads it (cortexComponentsOf), not with
 *   parseCortexManifest, which refuses the flat manifest form the bundled packages use.
 * @structure PACKAGE_COMPONENT_TYPES · PackageValidateDeps · PackageValidateOptions ·
 *   validatePackageComponents(deps, components, opts) · dependencyCycles(components) ·
 *   packageInvalidRefusal(problems)
 * @usage
 *   const problems = await validatePackageComponents({ storage, config }, components, { owner, packageName });
 *   if (problems.length) return packageInvalidRefusal(problems);
 * @version-history
 *   2026-12-30 — A manifest is read by utils/read-yaml.ts, within its limits (security review portion 98, V8-1).
 *   2026-12-30 — A memory part's entries are checked as the install checks them (security review portion 98).
 *   2026-12-26 — An extension keeps an ODPS address the stored version or a verified export has; a new one is
 *     http or https (`storedComponents`, `restoring`; security review U8).
 *   v1.2.0 — 2026-12-14 — A skill component's `meta.skill.visibility` is "organism" or absent, and its
 *     `meta.skill.organism` an organism key (package-skill-component.ts; fourth chat walk C5); an install
 *     bundle whose package's skill names an organism the bundle does not make is a problem.
 *   v1.1.0 — 2026-12-05 — An install bundle whose example rows name a space that is not a row space of
 *     the workspace's manifest is a problem (services/install-set/set-examples.ts).
 *   v1.0.0 — 2026-12-03 — Initial (aimeat-apps RELEASE.md V1).
 */
import { readYaml } from '../../../../utils/read-yaml.js';
import type { AimeatConfig } from '../../../../config.js';
import type { Storage, PackageComponent, PackageComponentType, InstalledComponent } from '../../../../storage/interface.js';
import { lintAppArtifact } from '../../../app/artifact-lint.js';
import { parseBundledCrews } from '../../../app/bundled-crews.js';
import { validateCortexAgents } from '../../../../models/crew-def-schemas.js';
import { parseAppTour } from '../../../app/tour.js';
import { parseAppWorkspaces, checkAppWorkspaces } from '../../../app/workspaces.js';
import { buildExtensionRecordFromManifest, EXT_NAME_PATTERN } from '../../../extension/manifest.js';
import { odpsWriteRefusal, extensionOdpsKey } from '../../../exchange/odps-write.js';
import { cortexComponentsOf } from '../../../component-memory/package-component-collisions.js';
import { memoryComponentProblem, reservedKeysInComponent, reservedComponentMessage } from '../../../component-memory/package-memory-component.js';
import { skillFilesOf, skillEncodingsOf, rebindSkillMd, skillOrganismRequestOf } from '../../../component/package-skill-component.js';
import { validateSkillFiles } from '../../../skill/md.js';
import { SkillValidationError } from '../../../skill-record/errors.js';
import { skillFileBytes } from '../../../skill/files.js';
import { bundleOfComponents } from '../../../install-set/set-spec.js';
import { exampleRowProblems } from '../../../install-set/set-examples.js';
import { checkWorkspaceManifest } from '../../../workspace/provision.js';
import { planPackageConfig } from '../package-config.js';
import { extensionPartsOf } from '../../../extension/component-content.js';
import { functionComponentProblems } from '../../../component/package-function-component.js';

/** Every component type a package may carry. A Record, so a new PackageComponentType fails to compile here. */
const TYPES: Record<PackageComponentType, true> = {
    csm: true, extension: true, cortex: true, app: true, msm: true, memory: true, translation: true, skill: true, function: true,
};
export const PACKAGE_COMPONENT_TYPES = Object.keys(TYPES) as PackageComponentType[];
/** An own key of TYPES only, so "toString" or "constructor" is not a component type. */
const isComponentType = (t: unknown): t is PackageComponentType => typeof t === 'string' && Object.hasOwn(TYPES, t);

export interface PackageValidateDeps {
    storage: Storage;
    config: AimeatConfig;
}

export interface PackageValidateOptions {
    /** The bare account name writing the package; the extension builder and the config plan take it. */
    owner: string;
    /** The package name, part of the name an extension component is registered under. */
    packageName: string;
    /**
     * Group ids written in the same call. A bundle may list them although they are not stored yet;
     * the group this write creates or extends is always among them.
     */
    writingGroupIds?: string[];
    /** The components of the version stored now: an extension keeps an ODPS address it has there. */
    storedComponents?: readonly { id: string; type: string; content: string }[];
    /** The package is a copy of one a node stored (a signed export), so its ODPS addresses stay as they are. */
    restoring?: boolean;
}

/** The component fields the checks read; a request body or a parsed ZIP has this shape before normalising. */
export interface ValidatedComponent {
    id: unknown;
    type: unknown;
    content?: unknown;
    dependencies?: unknown;
    meta?: unknown;
}

/** The refusal a write with problems gets: 400 PACKAGE_INVALID with every problem listed. */
export function packageInvalidRefusal(problems: string[]): { ok: false; status: 400; code: 'PACKAGE_INVALID'; message: string; problems: string[] } {
    return {
        ok: false, status: 400, code: 'PACKAGE_INVALID',
        message: `The package was not written, because the install would refuse it: ${problems.join(' ')}`,
        problems,
    };
}

const label = (id: unknown): string => (typeof id === 'string' && id ? `"${id}"` : '(no id)');

/**
 * Every dependency cycle among the components, each as the ids along it with the first id repeated
 * at the end. The install's sortByDependencies ignores a cycle and installs in an order that does not
 * hold, so a cycle is found here instead. Unknown ids are skipped; they are their own problem.
 */
export function dependencyCycles(components: Array<{ id: string; dependencies: string[] }>): string[][] {
    // A duplicated id is its own problem; its dependencies are joined, so no cycle hides behind it.
    const deps = new Map<string, string[]>();
    for (const c of components) deps.set(c.id, [...(deps.get(c.id) ?? []), ...c.dependencies]);
    const state = new Map<string, 'open' | 'done'>();
    const stack: string[] = [];
    const cycles: string[][] = [];
    const seen = new Set<string>();
    const visit = (id: string): void => {
        state.set(id, 'open');
        stack.push(id);
        for (const dep of deps.get(id) ?? []) {
            if (!deps.has(dep)) continue;
            const s = state.get(dep);
            if (s === 'open') {
                const cycle = [...stack.slice(stack.indexOf(dep)), dep];
                // One entry per cycle, whichever component the search entered it from.
                const key = [...cycle.slice(0, -1)].sort().join('\u0000');
                if (!seen.has(key)) { seen.add(key); cycles.push(cycle); }
            } else if (s === undefined) {
                visit(dep);
            }
        }
        stack.pop();
        state.set(id, 'done');
    };
    for (const c of components) if (!state.has(c.id)) visit(c.id);
    return cycles;
}

/** An extension component's content as the registrar and package-config.ts read it. */

/** An app component: the refusing level of the publish lint, the crew-defs, the tour and the workspaces. */
async function appProblems(deps: PackageValidateDeps, id: string, html: string, carriesCortex: boolean): Promise<string[]> {
    const out: string[] = [];
    // The asset probe asks this node for each URL the app loads. A cortex the package itself carries is
    // not served here until it is installed, so with a cortex component the probe would refuse a
    // working app; the other blocking checks still run.
    const lintConfig = carriesCortex ? { ...deps.config, appAssetProbe: false } : deps.config;
    const lint = await lintAppArtifact(html, lintConfig);
    for (const f of lint.blocking) out.push(`${label(id)}: APP_ARTIFACT_BROKEN (${f.pitfall}): ${f.message}`);
    // The registrar validates bundled crew-defs with the publish route's function and refuses the app.
    const crews = parseBundledCrews(html);
    if (crews) {
        const checked = validateCortexAgents(crews);
        if (!checked.ok) out.push(`${label(id)}: the app declares crew-defs that are not valid: ${checked.errors.join('; ')}`);
    }
    // publishApp refuses a tour and a workspace declaration that cannot be used (APP_TOUR_INVALID,
    // APP_WORKSPACE_INVALID). The config declaration is checked by the config plan below.
    const tour = parseAppTour(html);
    if (tour && 'error' in tour) out.push(`${label(id)}: APP_TOUR_INVALID: the app's guided tour cannot be used: ${tour.error}`);
    const ws = parseAppWorkspaces(html);
    if (ws) {
        const why = 'error' in ws ? ws.error : await checkAppWorkspaces(deps.storage, ws.workspaces);
        if (why) out.push(`${label(id)}: APP_WORKSPACE_INVALID: the app's workspace declaration cannot be used: ${why}`);
    }
    return out;
}

/** An extension component: the manifest builder the registrar calls, the stored name, and the ODPS ceilings. */
function extensionProblems(deps: PackageValidateDeps, opts: PackageValidateOptions, id: string, content: string): string[] {
    const parts = extensionPartsOf(content);
    if (parts.sharedProblem) return [`${label(id)}: ${parts.sharedProblem}`];
    const built = buildExtensionRecordFromManifest(parts.manifest ?? '', parts.scripts ?? {}, deps.config, opts.owner, new Date().toISOString(), false);
    if (!built.ok) return [`${label(id)}: the extension manifest does not build: ${built.code}: ${built.message}`];
    // The install registers it as {package}-{installer}-{8 hex}-{component id} (package-install.ts
    // registeredNameFor), and that name is the memory address, held to EXT_NAME_PATTERN. Checked with
    // the author's account name; an installer's longer name can still exceed the length.
    const registeredAs = `${opts.packageName}-${opts.owner}-00000000-${id}`;
    if (!EXT_NAME_PATTERN.test(registeredAs)) {
        return [`${label(id)}: the extension would be installed as "${registeredAs}", which is not a valid extension name (lowercase letters, digits and hyphens, at most 128 characters). Use a component id and a package name of lowercase letters, digits and hyphens.`];
    }
    const refusal = (stored: unknown) => odpsWriteRefusal(extensionOdpsKey(registeredAs), built.record, stored, { restoring: opts.restoring });
    let odps = refusal(null);
    const before = odps && opts.storedComponents?.find(c => c.id === id && c.type === 'extension');
    if (before) {
        const old = extensionPartsOf(before.content);
        const was = buildExtensionRecordFromManifest(old.manifest ?? '', old.scripts ?? {}, deps.config, opts.owner, new Date().toISOString(), false);
        if (was.ok) odps = refusal(was.record);
    }
    return odps ? [`${label(id)}: ${odps.code}: ${odps.message}`] : [];
}

/**
 * A cortex component, read as the registrar reads it. The registrar installs a manifest of any YAML
 * value (a plain text manifest gives a cortex named by its label), so only text that is not YAML at
 * all and libs that are not file texts are problems: the first installs a cortex with no manifest,
 * the second fails at the lib write after the cortex record exists.
 */
function cortexProblems(id: string, content: string): string[] {
    const { manifestStr, libs } = cortexComponentsOf(content);
    const out: string[] = [];
    try { readYaml(manifestStr); }
    catch (err) { out.push(`${label(id)}: the cortex manifest is not YAML: ${(err as Error).message}`); }
    if (!libs || typeof libs !== 'object' || Array.isArray(libs) || Object.values(libs).some(v => typeof v !== 'string')) {
        out.push(`${label(id)}: the cortex libs are an object of file name: source text`);
    }
    return out;
}

/** A skill component, checked as registerSkillComponent checks it before it publishes the skill. */
function skillProblems(id: string, content: string, meta: unknown, appIds: Set<string>, owner: string): string[] {
    const files = skillFilesOf(content);
    if (!files) return [`${label(id)}: INVALID_SKILL: the content must be { "files": { "SKILL.md": "...", ... } }`];
    const given = (meta as { skill?: { bindsTo?: unknown } } | undefined)?.skill?.bindsTo;
    const bindsTo = typeof given === 'object' && given !== null ? 'an object' : given;
    const out: string[] = [];
    if (typeof bindsTo !== 'string' || !appIds.has(bindsTo)) {
        out.push(`${label(id)}: SKILL_UNBOUND: the skill binds to "${String(bindsTo)}" in meta.skill.bindsTo, which is not an app component of this package (its app components: ${[...appIds].map(a => `"${a}"`).join(', ') || 'none'}).`);
    }
    // A package may ask only that the members of its set's organism read the skill, never more.
    const asked = (meta as { skill?: { visibility?: unknown; organism?: unknown } } | undefined)?.skill;
    if (asked?.visibility !== undefined && asked.visibility !== 'organism') {
        out.push(`${label(id)}: SKILL_VISIBILITY: meta.skill.visibility is "organism" or absent. A package skill installs as the installer's alone, and "organism" shares it with the members of the organism its set makes; a package never makes a skill public.`);
    }
    if (asked?.organism !== undefined && (typeof asked.organism !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(asked.organism))) {
        out.push(`${label(id)}: SKILL_VISIBILITY: meta.skill.organism is the key of an organism the install bundle makes (lowercase letters, digits and hyphens).`);
    }
    const encodings = skillEncodingsOf(content);
    const fileMap = new Map<string, string | Buffer>(Object.entries(files).map(([path, value]) => [path, encodings[path] ? skillFileBytes(value, encodings[path]) : value]));
    fileMap.set('SKILL.md', rebindSkillMd(files['SKILL.md'], `app:${owner}/${String(bindsTo)}`));
    try { validateSkillFiles(fileMap); }
    catch (err) {
        if (!(err instanceof SkillValidationError)) throw err;
        out.push(`${label(id)}: ${err.code}: ${err.message}`);
    }
    return out;
}

/** The components of a group a bundle lists: from this write, else the stored version the install would take. */
async function groupComponents(storage: Storage, groupId: string): Promise<PackageComponent[] | null> {
    const pkg = await storage.getLatestPublished(groupId) ?? (await storage.listVersions(groupId, 1, 0)).versions[0];
    return pkg ? pkg.components : null;
}

/** A package that carries an install bundle: the bundle parses, its workspaces and groups resolve, its config fits. */
async function bundleProblems(deps: PackageValidateDeps, opts: PackageValidateOptions, components: Array<{ type: string; content: string }>, self: PackageComponent[]): Promise<string[]> {
    const parsed = bundleOfComponents(components);
    if (!parsed) return [];
    const bundleId = components.find(c => c.type === 'memory' && c.content.includes('aimeat.install-bundle/1'));
    const where = `${label((bundleId as { id?: unknown } | undefined)?.id)} (install bundle)`;
    if (!parsed.ok) return [`${where}: ${parsed.message}`];
    const out: string[] = [];
    for (const org of parsed.value.organisms) {
        for (const ws of org.workspaces) {
            const why = await checkWorkspaceManifest(deps.storage, 'package-write-check', ws.name, ws.manifest);
            if (why) out.push(`${where}: workspace "${org.key}/${ws.key}": ${why}`);
            // Example rows go to a row space of the same manifest (services/install-set/set-examples.ts).
            for (const problem of exampleRowProblems(org.key, ws)) out.push(`${where}: ${problem}`);
        }
    }
    const selfGroup = `${opts.packageName}::${opts.owner}`;
    const writing = new Set([selfGroup, ...(opts.writingGroupIds ?? [])]);
    for (const pkg of parsed.value.packages) {
        const comps = pkg.groupId === selfGroup ? self
            : await groupComponents(deps.storage, pkg.groupId);
        if (!comps) {
            if (!writing.has(pkg.groupId)) out.push(`${where}: it lists the package "${pkg.groupId}", which this node does not have. Write that package first.`);
            continue;
        }
        // A skill for the members of an organism names one this bundle makes (install/internal/set-skills.ts).
        for (const c of comps.filter(k => k.type === 'skill')) {
            const asked = skillOrganismRequestOf(c.meta);
            const keys = parsed.value.organisms.map(o => o.key);
            if (asked && (asked.organism ? !keys.includes(asked.organism) : keys.length !== 1)) {
                out.push(`${where}: the skill "${c.id}" of "${pkg.groupId}" asks for ${asked.organism ? `the organism "${asked.organism}"` : 'the bundle\'s only organism'} in meta.skill.organism, and the bundle's organisms are: ${keys.map(k => `"${k}"`).join(', ') || 'none'}.`);
            }
        }
        if (Object.keys(pkg.config).length === 0) continue;
        // The install-set plan checks a group's config the same way (install/set-apply.ts prepare).
        const planned: InstalledComponent[] = comps.map(c => ({ componentId: c.id, type: c.type, registeredAs: c.id, originalHash: '', customized: false }));
        const plan = planPackageConfig(comps, planned, pkg.config, { config: deps.config, owner: opts.owner });
        if (!plan.ok) out.push(`${where}: the config for "${pkg.groupId}": ${plan.code}: ${plan.message}`);
    }
    return out;
}

/**
 * Every problem the install would find in these components, each naming its component id. Empty
 * means the package may be written. Reads storage (a bundle's groups, the workspace manifest
 * meta-schema) and the node over HTTP (the app lint's asset probe); writes nothing.
 */
export async function validatePackageComponents(
    deps: PackageValidateDeps,
    given: ValidatedComponent[],
    opts: PackageValidateOptions,
): Promise<string[]> {
    const problems: string[] = [];

    // 1. The shape every component has: an id, a known type, string content, a list of dependencies.
    const components = given.filter(c => c !== null && typeof c === 'object' && !Array.isArray(c));
    const notObjects = given.length - components.length;
    if (notObjects) problems.push(`${notObjects} of the components ${notObjects === 1 ? 'is not an object' : 'are not objects'}: a component is { id, type, content, dependencies }.`);
    const ids = new Map<string, number>();
    for (const c of components) {
        if (typeof c.id !== 'string' || !c.id) { problems.push(`A component has no id: every component has a non-empty string id.`); continue; }
        ids.set(c.id, (ids.get(c.id) ?? 0) + 1);
    }
    for (const [id, n] of ids) if (n > 1) problems.push(`${label(id)}: the id is used by ${n} components; component ids are unique in a package.`);
    for (const c of components) {
        if (!isComponentType(c.type)) {
            problems.push(`${label(c.id)}: the type "${String(c.type)}" is not a component type (${PACKAGE_COMPONENT_TYPES.join(', ')}).`);
        }
        if (c.content !== undefined && typeof c.content !== 'string') problems.push(`${label(c.id)}: content is a string.`);
        if (c.dependencies !== undefined && (!Array.isArray(c.dependencies) || c.dependencies.some(d => typeof d !== 'string'))) {
            problems.push(`${label(c.id)}: dependencies is a list of component ids.`);
        }
    }

    // 2. Dependencies name components of this package, and form no cycle.
    const graph = components
        .filter(c => typeof c.id === 'string' && c.id)
        .map(c => ({ id: c.id as string, dependencies: Array.isArray(c.dependencies) ? c.dependencies.filter((d): d is string => typeof d === 'string') : [] }));
    for (const c of graph) {
        for (const dep of c.dependencies) {
            if (!ids.has(dep)) problems.push(`${label(c.id)}: it depends on "${dep}", which is not a component of this package.`);
        }
    }
    for (const cycle of dependencyCycles(graph)) problems.push(`${label(cycle[0])}: the dependencies form a cycle: ${cycle.join(' -> ')}.`);

    // 3. Per type, with the function the install or the registrar calls. Only well-formed components.
    const typed = components.filter((c): c is ValidatedComponent & { id: string; type: PackageComponentType } =>
        typeof c.id === 'string' && !!c.id && isComponentType(c.type) && (c.content === undefined || typeof c.content === 'string'));
    const appIds = new Set(typed.filter(c => c.type === 'app').map(c => c.id));
    const carriesCortex = typed.some(c => c.type === 'cortex');
    for (const c of typed) {
        const content = (c.content as string | undefined) ?? '';
        if (c.type === 'app') problems.push(...await appProblems(deps, c.id, content, carriesCortex));
        else if (c.type === 'extension') problems.push(...extensionProblems(deps, opts, c.id, content));
        else if (c.type === 'cortex') problems.push(...cortexProblems(c.id, content));
        else if (c.type === 'skill') problems.push(...skillProblems(c.id, content, c.meta, appIds, opts.owner));
        else if (c.type === 'function') problems.push(...functionComponentProblems(c.id, content));
        else if (c.type === 'memory') {
            // The installed name is not known here; a key is reserved by its own text, not by that name.
            const reserved = reservedKeysInComponent(c.type, content, c.id);
            if (reserved.length) problems.push(`${label(c.id)}: RESERVED_KEY: ${reservedComponentMessage(c.id, reserved)}`);
            const unfit = memoryComponentProblem(c.type, content, c.id, deps.config.memoryMaxValueSizeKb);
            if (unfit) problems.push(`${label(c.id)}: INVALID_MEMORY_ENTRY: ${unfit}`);
        }
    }

    // The components as the install reads them, for the config plan and the bundle.
    const normalized: PackageComponent[] = typed.map(c => ({
        id: c.id, type: c.type, label: '', content: (c.content as string | undefined) ?? '', contentHash: '',
        dependencies: Array.isArray(c.dependencies) ? c.dependencies as string[] : [],
        ...(c.meta && typeof c.meta === 'object' ? { meta: c.meta as Record<string, unknown> } : {}),
    }));
    // The package's own declarations with no values given: an app config declaration that does not
    // parse, and an extension default `{ "$app": id }` that names no app of the package.
    const own = planPackageConfig(normalized, normalized.map(c => ({ componentId: c.id, type: c.type, registeredAs: c.id, originalHash: '', customized: false })), undefined, { config: deps.config, owner: opts.owner });
    if (!own.ok) problems.push(`${own.code}: ${own.message}`);

    // 4. An install bundle carried as a memory component.
    problems.push(...await bundleProblems(deps, opts, normalized, normalized));
    return problems;
}
