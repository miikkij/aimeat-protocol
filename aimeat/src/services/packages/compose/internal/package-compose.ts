/**
 * @file services/packages/compose/internal/package-compose.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Building a package out of apps the owner already published, with the cortexes those
 *   apps load, and an honest list of what the receiving node has to supply itself.
 *
 *   WHY THIS EXISTS. A package's components were written by hand: whoever wanted one had to paste
 *   every app's source, name its cortexes and get the dependency order right, which is why the only
 *   packages on this node were the five the node seeds itself. The node already knows what each app
 *   needs — services/dependency-map.ts reads it from the SOURCE at publish time and stores it — so
 *   composing is reading that map rather than asking a person to repeat it.
 *
 *   THREE KINDS OF DEPENDENCY, AND ONLY ONE OF THEM TRAVELS.
 *     · A cortex the OWNER installed is packaged, once, however many of the chosen apps load it.
 *       The app's address is resolved as the lib route resolves it (findCortex). Another account's
 *       cortex is packaged only while it is public and active, which every account already reads
 *       and loads, and a note names its installer; a private or inactive one is named in `expects`,
 *       as an extension is, because packaging it copies work its author has not shared.
 *     · A cortex the NODE ships is never packaged. Copying it would give the installed apps a
 *       private second copy of a shared library while the rest of the node keeps using the first.
 *     · A library pack is never packaged. The node serves those from public/lib and src/static, each
 *       with a licences.json entry; copying one makes an operator redistribute a library nothing
 *       declared.
 *     · An extension is not packaged in this slice, whoever owns it. ExtensionRecord keeps no
 *       verbatim manifest, so packaging one means writing a YAML re-serialiser for a format that
 *       carries config values, pricing, permissions and the email policy — a second implementation
 *       whose lossy round trip installs something broken or over-privileged. It is named as an
 *       expectation, and the compose refuses by default rather than shipping a package that cannot
 *       work.
 *
 *   Everything not packaged lands in `expects`, which travels on the package record so a person
 *   reading the offer sees what their node must already have.
 *
 *   AN APP'S SKILLS TRAVEL WITH IT. The composer's own skills bound to a chosen app become `skill`
 *   components that depend on it (package-skill-component.ts), so the installer's AI has the
 *   operating guide for every app it installs. `includeSkills: false` leaves them behind.
 * @structure ComposeExpectations · PackageComposeResult · composePackageFromApps(deps, caller, input)
 * @usage
 *   import { composePackageFromApps } from './package-compose.js';
 *   const out = await composePackageFromApps({ storage, config }, caller, { name, apps });
 * @version-history
 *   2026-12-29 — A packaged app's data map names the data packages it reads only while they are public, as every
 *     other reader of the map is told, and a note says how many were left out (security review portion 90, A-2).
 *   2026-12-25 — A cortex name several accounts hold is its first holder's (component-address/address.ts).
 *   2026-12-26 — The composing account is read before the apps are, and the package is stored only while
 *     it stands, 410 ACCOUNT_GONE (services/account/late-write.ts; security review portion 60).
 *   v1.8.3 — 2026-12-07 — The note names the apps' descriptions for AIs, not the project's own name.
 *   v1.8.2 — 2026-11-21 — A shipped cortex is known by the `system@` prefix (utils/node-seed-lock.ts):
 *     one stored under an earlier node id travelled in the package and was named as another account's.
 *   v1.8.1 — 2026-11-20 — The data-map id comes from services/app-record/app-ref.ts (appDataMapId) instead
 *     of a regex of this file's own; no change in behaviour.
 *   v1.8.0 — 2026-11-01 — Another account's public, active cortex travels in the package again, and a
 *     note names its installer; a private or inactive one stays in expects.cortex (Jouni's ruling on
 *     the v1.7.0 change).
 *   v1.7.0 — 2026-11-01 — A cortex dependency is resolved with findCortex for the composer and packaged
 *     only when the composer installed it; another account's cortex is named in expects.cortex and a
 *     note names it. The raw name lookup copied another account's private cortex, manifest and lib
 *     files, into the composer's package (secaudit2026oct31w2 round 11,
 *     planComposeFromApps:cortex-copied-without-holder-check).
 *   v1.6.0 — 2026-10-02 — An app component carries its public data map and its tool list without prices
 *     in meta.app (datamap, tools). The sheet read a map nothing wrote, so it said "not written down"
 *     for every app.
 *   v1.5.0 — 2026-10-02 — Composing again under a name the caller already has publishes the group's next
 *     version instead of refusing 409 (`newVersion` in the result); planComposeFromApps() plans without
 *     writing, for the set composer (package-compose-set.ts). Package sale design, phase 4.
 *   v1.4.0 — 2026-10-02 — The extensions a packaged cortex calls are read from its library files and
 *     named in `expects` (and refused without allow_expectations), as the app's own calls are. Only the
 *     app's edges were read, and an app reaches an extension through its cortex.
 *   v1.3.0 — 2026-10-01 — `outcome` and `prompts` go into the manifest as `sheet`, the author's words
 *     at the head of the package's "what you get" sheet (services/packages/compose/package-sheet.ts).
 *   v1.2.0 — 2026-09-30 — The composer's own skills bound to each app travel as `skill` components
 *     (`includeSkills`, default true), and the notes name them instead of saying they stay behind.
 *   v1.1.0 — 2026-09-12 — PackageComposeCaller loses `sub`: it was forwarded to createPackageGroup
 *     as the fallback identity resolveGhii took, and nothing needs it now.
 *     wish-identity-gate-sees-resolveghii.
 *   v1.0.0 — 2026-09-05 — Initial.
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage, PackageRecord, AppRecord, CortexExtensionRecord } from '../../../../storage/interface.js';
import { requirementsOf, appRef, extractDependencies } from '../../../dependency-map.js';
import { findCortex } from '../../../component-address/address.js';
import {
    createPackageGroup, addPackageVersion, hashContent,
    type PackageWriteResult, type RawComponentInput,
} from '../package-create.js';
import { boundSkillComponents } from '../../../component/package-skill-component.js';
import { publicDataMap } from '../../../data-map-record/data-map-types.js';
import { readAppDataMap } from '../../../data-map/data-map-store.js';
import { mapToldTo } from '../../../compliance/data-map-access.js';
import { appToolsKey } from '../../../../models/app-tool-schemas.js';
import { toolsForPackage } from '../../../component/package-app-tools.js';
import { appDataMapId } from '../../../app-record/app-ref.js';
import { isNodeSeedLock } from '../../../../utils/node-seed-lock.js';
import { accountsNow, type AccountsNow } from '../../../account/late-write.js';

/** What the installing node must already have, because this package deliberately does not carry it. */
export interface ComposeExpectations {
    /** Cortexes this node ships. Present on every AIMEAT node, so naming them is enough. */
    cortex: string[];
    /** Extensions the apps call. Not packaged in this slice; the installer installs them. */
    extensions: string[];
    /** Library packs the node serves from its own files. */
    packs: string[];
}

export type PackageComposeResult =
    | { ok: true; package: PackageRecord; expects: ComposeExpectations; notes: string[]; newVersion?: boolean }
    | { ok: false; status: number; code: string; message: string };

export interface PackageComposeDeps {
    storage: Storage;
    config: AimeatConfig;
}

export interface PackageComposeCaller {
    owner: string;
    ownerGhii: string;
    /** The owner's account, read by a caller that did other work first (the publish gate, a set). Absent: read when the compose starts. */
    accounts?: AccountsNow;
}

export interface PackageComposeInput {
    name: string;
    /** Filenames of the caller's own published apps, e.g. ["shop.html", "admin.html"]. */
    apps: string[];
    description?: string;
    category?: string;
    tags?: string[];
    visibility?: string;
    status?: string;
    /** Package the owner's own cortexes too. Default true. */
    includeCortex?: boolean;
    /** Package the caller's own skills bound to these apps. Default true. */
    includeSkills?: boolean;
    /** Compose even when an app calls an extension this package cannot carry. Default false. */
    allowExpectations?: boolean;
    /** What the package gives a person, in one sentence: the head of its sheet (package-sheet.ts). */
    outcome?: string;
    /** Up to three things to ask one's AI once it is installed. */
    prompts?: string[];
}

/** The last path segment of a dependency name, since a cortex ref may carry a namespace. */
function shortCortexName(name: string): string {
    const parts = name.split('/').filter(Boolean);
    return parts[parts.length - 1] ?? name;
}

/**
 * The cortex record a dependency name reaches for this owner (findCortex, the rule the lib route
 * serves by), or null when the node has none, and compose then names it in `expects`.
 */
function cortexNamed(storage: Storage, name: string, owner: string): Promise<CortexExtensionRecord | null> {
    return findCortex(storage, name, owner);
}

/**
 * Whether a cortex record travels in the composer's package: the composer installed it, or another
 * account did and keeps it public and active (Jouni, 2026-11-01). A shipped cortex never travels, and
 * another account's private or inactive one stays with its author.
 */
function cortexTravels(record: CortexExtensionRecord, composer: string): boolean {
    if (record.installedBy === composer) return true;
    // Shipped by this node, under this node id or an earlier one (utils/node-seed-lock.ts).
    if (isNodeSeedLock(record.installedBy)) return false;
    return record.visibility === 'public' && record.status === 'active';
}

/** A component id that survives registeredNameFor and reads as itself in a dependency list. */
function cortexComponentId(name: string): string {
    return `cortex-${shortCortexName(name)}`;
}

/**
 * The app manifest fields that travel with a packaged app.
 *
 * Everything absent here is absent on purpose, and PackageAppMeta in storage/types/packages.ts carries
 * the reason for each one.
 */
function appMetaOf(app: AppRecord): Record<string, unknown> {
    const m = app.manifest;
    const meta: Record<string, unknown> = {
        name: m.name,
        description: m.description,
        category: m.category,
        tags: m.tags ?? [],
    };
    if (m.descriptions) meta.descriptions = m.descriptions;
    if (m.version) meta.version = m.version;
    if (m.icon) meta.icon = m.icon;
    if (m.usesCortex?.length) meta.usesCortex = m.usesCortex;
    return { app: meta };
}

/**
 * A cortex as a package component: the manifest AND its lib files.
 *
 * NOT fetchComponentContent, which returns the manifest alone. That shape is for comparing hashes;
 * packaging with it would ship a cortex whose code is missing, and the install would succeed.
 */
async function cortexComponentContent(storage: Storage, name: string): Promise<string | null> {
    const ctx = await storage.getCortexExtension(name);
    if (!ctx) return null;

    const libs: Record<string, string> = {};
    for (const libName of ctx.activationArtifacts?.libFiles ?? []) {
        const content = await storage.getCortexLibFile(name, libName);
        if (content !== null) libs[libName] = content;
    }
    return JSON.stringify({ manifest: ctx.manifest, libs });
}

/**
 * Compose one package from the caller's own apps.
 *
 * Authorisation happened before this call. What is decided HERE is what an authorised caller may
 * PACKAGE: their own apps, and nobody else's, because packaging another person's app is a copy of
 * their work under the copier's name.
 */
/** The author's sheet fields, when they gave any: `{ sheet: { outcome, prompts } }`, else nothing. */
function composeSheet(input: PackageComposeInput): { sheet?: { outcome?: string; prompts?: string[] } } {
    const outcome = typeof input.outcome === 'string' ? input.outcome.trim().slice(0, 300) : '';
    const prompts = Array.isArray(input.prompts)
        ? input.prompts.filter((p): p is string => typeof p === 'string' && !!p.trim()).map(p => p.trim().slice(0, 300)).slice(0, 3)
        : [];
    if (!outcome && !prompts.length) return {};
    return { sheet: { ...(outcome ? { outcome } : {}), ...(prompts.length ? { prompts } : {}) } };
}

/** What a compose would write, read and checked, with nothing written yet. */
export type PackageComposePlan =
    | { ok: true; components: RawComponentInput[]; appComponents: RawComponentInput[]; apps: AppRecord[]; expects: ComposeExpectations; notes: string[] }
    | { ok: false; status: number; code: string; message: string };

/**
 * Read the caller's apps and plan the package: its components, what it expects, and the notes. The
 * set composer (package-compose-set.ts) plans every app this way before it writes anything.
 */
export async function planComposeFromApps(
    deps: PackageComposeDeps,
    caller: PackageComposeCaller,
    input: PackageComposeInput,
): Promise<PackageComposePlan> {
    const { storage } = deps;
    const apps: AppRecord[] = [];
    const includeCortex = input.includeCortex !== false;
    const includeSkills = input.includeSkills !== false;
    /** The composer's own skills bound to the apps, each after the app it binds to. */
    const skillComponents: RawComponentInput[] = [];
    const unreadableSkills: string[] = [];

    if (!input.name || typeof input.name !== 'string') {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'name is required and must be a string' };
    }
    if (!Array.isArray(input.apps) || input.apps.length === 0) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'apps must be an array with at least 1 filename' };
    }

    const expects: ComposeExpectations = { cortex: [], extensions: [], packs: [] };
    const notes: string[] = [];
    const appComponents: RawComponentInput[] = [];
    /** cortex component id -> component, so two apps sharing a cortex package it once. */
    const cortexComponents = new Map<string, RawComponentInput>();
    const seenExpect = { cortex: new Set<string>(), extensions: new Set<string>(), packs: new Set<string>() };
    /** The expected cortex names another account installed, for the notes. */
    const heldByOthers = new Set<string>();
    /** Another account's public, active cortex the package carries: name -> its installer, for the notes. */
    const carriedFromOthers = new Map<string, string>();
    /** How many data packages the apps' data maps name that are not public, for the notes. */
    let readsLeftOut = 0;

    for (const filename of input.apps) {
        if (typeof filename !== 'string' || !filename) {
            return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'every entry in apps must be a filename' };
        }

        const app = await storage.getApp(caller.ownerGhii, filename);
        if (!app) {
            // 404 rather than 403 whether it is missing or somebody else's: the read doors answer the
            // same way, and saying "that is not yours" tells a stranger it exists.
            return { ok: false, status: 404, code: 'NOT_FOUND', message: `You have no app named ${filename}` };
        }
        apps.push(app);

        const source = app.data.toString('utf-8');
        const needs = await requirementsOf(storage, 'app', appRef(caller.owner, filename));
        const dependencies: string[] = [];

        for (const c of needs.cortex) {
            // The record the app's address reaches, by the rule the lib route and every cortex read
            // use (component-address.ts), with the composer as the caller.
            const record = await cortexNamed(storage, c.name, caller.owner);

            // Unknown to this node, shipped by it, or another account's cortex that is private or
            // inactive: named, never copied. The composer's own cortex travels, and so does another
            // account's public, active one, which every account on the node already reads and loads.
            if (!record || !cortexTravels(record, caller.owner)) {
                if (record && !isNodeSeedLock(record.installedBy)) heldByOthers.add(c.name);
                if (!seenExpect.cortex.has(c.name)) {
                    seenExpect.cortex.add(c.name);
                    expects.cortex.push(c.name);
                }
                continue;
            }
            if (!includeCortex) {
                if (!seenExpect.cortex.has(c.name)) {
                    seenExpect.cortex.add(c.name);
                    expects.cortex.push(c.name);
                }
                continue;
            }

            const id = cortexComponentId(c.name);
            if (record.installedBy !== caller.owner) carriedFromOthers.set(c.name, record.installedBy);
            if (!cortexComponents.has(id)) {
                const content = await cortexComponentContent(storage, record.name);
                if (content === null) {
                    return {
                        ok: false, status: 409, code: 'COMPONENT_UNREADABLE',
                        message: `${filename} loads cortex ${c.name}, which could not be read back for packaging`,
                    };
                }
                cortexComponents.set(id, {
                    id,
                    type: 'cortex',
                    label: record.shortName || shortCortexName(c.name),
                    content,
                    contentHash: hashContent(content),
                    dependencies: [],
                });
                // An app reaches an extension through its cortex, so the extensions the package needs
                // are mostly the cortex's, read from the library files it carries (the rule
                // refreshCortexDependencies applies). Reading only the app's own edges missed them.
                const libs = (JSON.parse(content) as { libs?: Record<string, string> }).libs ?? {};
                for (const e of extractDependencies(Object.values(libs).join('\n')).extensions) {
                    if (!seenExpect.extensions.has(e.name)) {
                        seenExpect.extensions.add(e.name);
                        expects.extensions.push(e.name);
                    }
                }
            }
            if (!dependencies.includes(id)) dependencies.push(id);
        }

        for (const e of needs.extensions) {
            if (!seenExpect.extensions.has(e.name)) {
                seenExpect.extensions.add(e.name);
                expects.extensions.push(e.name);
            }
        }
        for (const p of needs.packs) {
            if (!seenExpect.packs.has(p.name)) {
                seenExpect.packs.add(p.name);
                expects.packs.push(p.name);
            }
        }

        // What the app says about itself beside its bytes: where its data goes (the public form of its
        // data map, which the registrar already stores for the installer) and the tools it offers
        // agents, without prices (package-app-tools.ts). Composing dropped both until 2026-10-02, so
        // every package sheet said "nobody has written down" even for an app with a careful map.
        const meta = appMetaOf(app);
        const appMeta = meta.app as Record<string, unknown>;
        // The map lives under the app id without `.html` (data-map-access.ts appIdOf); the tool list
        // under the filename itself (app-tools-key.ts). Read each where its own writer put it.
        const map = await readAppDataMap(storage, caller.ownerGhii, appDataMapId(filename));
        if (map && map.source !== 'none') {
            // As a reader who is not the owner is told it: the data packages it reads by name only while they are public.
            const told = await mapToldTo(deps, caller.ownerGhii, null, map);
            if (told.dataMap) appMeta.datamap = publicDataMap(told.dataMap);
            readsLeftOut += told.readsNotPublic ?? 0;
        }
        const toolsRec = await storage.getMemory(caller.ownerGhii, appToolsKey(filename));
        const tools = toolsRec ? toolsForPackage(toolsRec.value) : null;
        if (tools) appMeta.tools = tools;

        appComponents.push({
            id: filename,
            type: 'app',
            label: app.manifest.name || filename,
            content: source,
            contentHash: hashContent(source),
            dependencies,
            meta,
        });

        // The app's operating guides: the caller's OWN skills bound to exactly this app, never one
        // the caller merely can read (package-skill-component.ts).
        if (includeSkills) {
            const bound = await boundSkillComponents(storage, caller.ownerGhii, `app:${caller.owner}/${filename}`, filename);
            for (const s of bound.components) skillComponents.push({ ...s, contentHash: hashContent(s.content) });
            unreadableSkills.push(...bound.unreadable);
        }
    }

    if (expects.extensions.length > 0 && input.allowExpectations !== true) {
        return {
            ok: false, status: 400, code: 'EXTENSION_NOT_PACKAGED',
            message: `These apps call extensions this package cannot include: ${expects.extensions.join(', ')}. `
                + 'Install them on the target node first, then compose again with allow_expectations to record them as requirements.',
        };
    }

    // A cortex registers before the app that names it, and a skill after the app it binds to.
    // sortByDependencies at install time reads this.
    const components: RawComponentInput[] = [...cortexComponents.values(), ...appComponents, ...skillComponents];

    const shipped = expects.cortex.filter(n => !heldByOthers.has(n));
    if (shipped.length > 0) {
        notes.push(`Expects cortexes this node ships: ${shipped.join(', ')}`);
    }
    if (heldByOthers.size > 0) {
        notes.push(`Expects cortexes other accounts keep private or inactive, which come only with their own author's package: ${[...heldByOthers].join(', ')}`);
    }
    if (carriedFromOthers.size > 0) {
        notes.push(`Includes public cortexes other accounts installed: ${[...carriedFromOthers].map(([n, by]) => `${n} (by ${by})`).join(', ')}`);
    }
    if (expects.packs.length > 0) {
        notes.push(`Expects library packs the node serves: ${expects.packs.join(', ')}`);
    }
    if (expects.extensions.length > 0) {
        notes.push(`Expects extensions installed separately: ${expects.extensions.join(', ')}`);
    }
    if (skillComponents.length > 0) {
        notes.push(`Includes the skills bound to these apps: ${skillComponents.map(s => s.label).join(', ')}. `
            + 'Installing publishes each in the installer\'s own skills, bound to their copy of the app.');
    } else if (!includeSkills) {
        notes.push('Skills bound to these apps stay behind (include_skills was false).');
    }
    if (unreadableSkills.length > 0) {
        notes.push(`These bound skills could not be read back and stay behind: ${unreadableSkills.join(', ')}`);
    }
    if (readsLeftOut > 0) {
        notes.push(`The data maps in this package leave out ${readsLeftOut} data package${readsLeftOut === 1 ? '' : 's'} the apps read that ${readsLeftOut === 1 ? 'is' : 'are'} not public. `
            + 'Your own data maps keep every one.');
    }
    // Said out loud because the omission is otherwise found by the installer, not by the author.
    notes.push('Screenshots, app tools, the apps\' descriptions for AIs, data maps and saved layouts stay behind: '
        + 'each is addressed by a filename that only exists once the package is installed.');

    return { ok: true, components, appComponents, apps, expects, notes };
}

/**
 * Compose one package from the caller's own apps, or, when the caller already has a package of that
 * name, publish its next version from the apps as they are now (wish
 * wish-compose-can-make-a-second-version-keeps-the-data-map-and-pac). A new version keeps the group's
 * description, visibility and listing; it is published unless `status` says otherwise, so a managed
 * install receives it.
 */
export async function composePackageFromApps(
    deps: PackageComposeDeps,
    caller: PackageComposeCaller,
    input: PackageComposeInput,
): Promise<PackageComposeResult> {
    const { storage, config } = deps;
    const accounts = caller.accounts ?? await accountsNow(storage, caller.owner);
    const plan = await planComposeFromApps(deps, caller, input);
    if (!plan.ok) return plan;
    const { components, appComponents, expects, notes } = plan;
    const changelog = `Made from ${appComponents.length === 1 ? 'the app' : 'the apps'} ${appComponents.map(c => c.id).join(', ')}`;
    // The author's own words for the sheet travel in the manifest beside `expects`.
    const manifest = JSON.stringify({ expects, ...composeSheet(input) });
    const groupId = `${input.name}::${caller.owner}`;
    const exists = (await storage.listVersions(groupId, 1, 0)).total > 0;

    const written: PackageWriteResult = exists
        ? await addPackageVersion({ storage, config }, { owner: caller.owner, accounts }, {
            groupId, components, changelog, manifest, status: input.status ?? 'published',
        })
        : await createPackageGroup(
            { storage, config },
            { owner: caller.owner, accounts },
            {
                name: input.name,
                components,
                // A composed package without a description reads as a blank column on every row that
                // ever shows it, and the composer knows something worth saying: which apps are in it.
                // A caller that gave a description keeps it.
                description: input.description?.trim()
                    || appComponents.map(c => (c.meta?.app as { name?: string } | undefined)?.name || c.id).join(', '),
                category: input.category,
                tags: input.tags,
                visibility: input.visibility,
                status: input.status,
                changelog,
                manifest,
            },
        );

    if (!written.ok) return written;
    if (exists) notes.push('Published as a new version of your package of this name; installs on the stable channel receive it.');
    return { ok: true, package: written.package, expects, notes, newVersion: exists };
}
