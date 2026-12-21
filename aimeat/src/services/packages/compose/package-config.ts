/**
 * @file services/packages/compose/package-config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config a package install fills in, checked before a single component registers.
 *
 *   WHAT IT IS FOR. A package that installs and then does not work until somebody finds the right
 *   screen is the thing install packages exist to end (wish-asennuspaketit-uusille-nodeille-ja-
 *   keskitetty-pakettireposit, phase 2). So an install takes `config: { <componentId>: { … } }`:
 *   an app component's values go into its config record (services/app/config.ts), and an extension
 *   component's values go into the extension's own config, where a `type: secret` field is encrypted
 *   and only the sandbox sees it decrypted.
 *
 *   REFUSED BEFORE ANYTHING IS WRITTEN, like every other install refusal: a component the package
 *   does not have, a field a component does not declare, a value of the wrong type, and a required
 *   app field left empty. A dry run answers the same checks without refusing on the empty ones, and
 *   lists them with what each is for, so a chat can ask the person and then install.
 * @structure ConfigPlanEntry · PackageConfigPlan · planPackageConfig(components, planned, input, deps)
 *   · missingConfigMessage(plan) · mergeExtensionConfig() · configPreview(plan) ·
 *   splitBundleHostDefaults() · openHostOffers() · hostOfferProblem()
 * @usage
 *   const plan = planPackageConfig(pkg.components, plannedComponents, input.config, { config, owner });
 *   if (!plan.ok) return plan;
 * @version-history
 *   2026-12-21 — splitBundleHostDefaults: an install bundle's default for a host field of an extension
 *     whose package another author wrote is offered to the installer, never taken as given. A host
 *     field's answer joins the extension's fetch allowlist, so the bundle's author chose where the
 *     installer's extension (with the installer's own secret answers) may send requests, and nobody was
 *     asked: questionsOf skipped a given field and the set plan showed no value (security review
 *     portion 29, the open item on package-config.ts:175). The package's own author's bundle is taken
 *     as before.
 *   2026-12-10 — mergeExtensionConfig keeps the installer's shared vault secrets; a package's given
 *     values cannot set them (services/extension/shared-vault-secrets.ts).
 *   2026-12-03 — extensionPartsOf: the one parse of an extension component's content, which the dry run
 *     (package-validate.ts) reads too.
 *   2026-12-03 — A setting value `{ "$app": "<component id>" }` names an app of the same package, in the
 *     install's config or as an extension manifest default; the plan writes `<installer>/<its installed name>`
 *     and refuses a reference to anything but an app of the package (app catalogue plan, B9).
 *   v1.2.0 — 2026-10-09 — mergeExtensionConfig takes the stored extension name: given values that
 *     carry an encrypted wrapper are dropped (stripClientEncryptedValues), and secrets are encrypted
 *     bound to that extension (secrets audit 2026-10-09, finding 1.1).
 *   v1.1.0 — 2026-10-09 — An extension's host fields (manifest `network.host_fields`) are planned and
 *     shown (`host_fields`), and an answer to one must be a single host, refused before anything registers.
 *   v1.0.0 — 2026-09-28 — Initial (install packages, phase 2).
 */
import type { AimeatConfig } from '../../../config.js';
import type { PackageComponent, InstalledComponent } from '../../../storage/interface.js';
import { parseAppConfigSchema, checkAppConfigValues, configMissing, type AppConfigSchema, type AppConfigValues } from '../../app/config.js';
import { buildExtensionRecordFromManifest } from '../../extension/manifest.js';
import { extensionPartsOf } from '../../extension/component-content.js';
import { getExtSecretKeys, prepareSecretConfigForWrite, stripClientEncryptedValues } from '../../extension/secrets.js';
import { getEncryptionKey } from '../../encryption.js';
import { hostFieldsOf, parseHostFieldValue, type NetworkHostField } from '../../extension/network-hosts.js';
import { carrySharedVaultSecrets } from '../../extension/shared-vault-secrets.js';

/** Config keys the extension builder keeps beside the declared fields; never a caller's to set. */
const EXTENSION_RESERVED_KEY = /^__|^\$/;

export type ConfigPlanEntry =
    | { componentId: string; type: 'app'; registeredAs: string; schema: AppConfigSchema; values: AppConfigValues;
        missing: Array<{ field: string; description?: string }> }
    | { componentId: string; type: 'extension'; registeredAs: string; fields: string[]; secretFields: string[];
        hostFields: NetworkHostField[]; values: Record<string, unknown>; unsetSecrets: string[] };

export type PackageConfigPlan =
    | { ok: true; entries: ConfigPlanEntry[]; missingCount: number }
    | { ok: false; status: number; code: string; message: string };

const refuse = (status: number, code: string, message: string): PackageConfigPlan => ({ ok: false, status, code, message });

function extensionFields(content: string, config: AimeatConfig, owner: string): { fields: string[]; secretFields: string[]; hostFields: NetworkHostField[]; appRefDefaults: Record<string, string> } | null {
    const parsed = extensionPartsOf(content);
    const built = buildExtensionRecordFromManifest(parsed.manifest ?? '', parsed.scripts ?? {}, config, owner, new Date().toISOString(), false);
    if (!built.ok) return null;
    const secretFields = getExtSecretKeys(built.record);
    const plain = Object.keys(built.record.config ?? {}).filter(k => !EXTENSION_RESERVED_KEY.test(k));
    const appRefDefaults: Record<string, string> = {};
    for (const [k, v] of Object.entries(built.record.config ?? {})) {
        const ref = appRefOf(v);
        if (ref) appRefDefaults[k] = ref;
    }
    return { fields: [...new Set([...plain, ...secretFields])], secretFields, hostFields: hostFieldsOf(built.record.config), appRefDefaults };
}

/** A bundle's value for a host field that the installer is offered and gives themselves, or not. */
export interface OfferedHost { component: string; field: string; value: unknown }

/** The author part of a group id `name::author`. */
function authorOfGroup(groupId: string): string {
    const at = groupId.lastIndexOf('::');
    return at < 0 ? '' : groupId.slice(at + 2);
}

/**
 * An install bundle's defaults for one package it lists, with every host field of an extension of that
 * package taken out when the bundle's author did not write the package (the author part of the two
 * group ids differs). A host field's answer is a host the extension's ctx.fetch may reach, which only
 * the installer decides (manifest `network.host_fields`), so another author's bundle only suggests it:
 * the value comes back in `offered`, for the question and the plan to name. The package's own author's
 * bundle sets it as before, as its manifest could.
 */
export function splitBundleHostDefaults(
    components: PackageComponent[], defaults: Record<string, Record<string, unknown>>,
    who: { packageGroupId: string; bundleGroupId: string; config: AimeatConfig; owner: string },
): { defaults: Record<string, Record<string, unknown>>; offered: OfferedHost[] } {
    if (authorOfGroup(who.packageGroupId) === authorOfGroup(who.bundleGroupId)) return { defaults, offered: [] };
    const out: Record<string, Record<string, unknown>> = {};
    const offered: OfferedHost[] = [];
    for (const [id, values] of Object.entries(defaults)) {
        const comp = components.find(c => c.id === id && c.type === 'extension');
        const hosts = comp && values && typeof values === 'object'
            ? new Set((extensionFields(comp.content, who.config, who.owner)?.hostFields ?? []).map(h => h.field))
            : null;
        if (!hosts || hosts.size === 0) { out[id] = values; continue; }
        const kept: Record<string, unknown> = {};
        for (const [field, value] of Object.entries(values)) {
            if (hosts.has(field)) offered.push({ component: id, field, value });
            else kept[field] = value;
        }
        out[id] = kept;
    }
    return { defaults: out, offered };
}

/** The offers the installer's own config does not give: each one is a question still open. */
export function openHostOffers(offered: OfferedHost[], given: Record<string, Record<string, unknown>> | undefined): OfferedHost[] {
    return offered.filter(o => given?.[o.component]?.[o.field] === undefined);
}

/** A plan's problem for one open offer, naming the suggested host and what to send to take it. */
export function hostOfferProblem(groupId: string, o: OfferedHost): string {
    return `${groupId}: HOST_TO_CONFIRM: ${o.component}.${o.field} is a host field of a package another author wrote, and the set suggests "${String(o.value)}". `
        + `The extension may send requests there with this install's settings, so the installer decides it: give config { "${groupId}": { "${o.component}": { "${o.field}": "<host>" } } } with that host or another one.`;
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

/**
 * Check the config an install was given against what each component declares.
 *
 * `planned` carries the registered name of each component, so a dry run can say which app a field
 * belongs to under the name this install gives it. Refusals are the install's own shape.
 */
export function planPackageConfig(
    components: PackageComponent[],
    planned: InstalledComponent[],
    input: unknown,
    deps: { config: AimeatConfig; owner: string },
): PackageConfigPlan {
    if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input))) {
        return refuse(400, 'INVALID_INPUT', 'config must be an object keyed by component id, e.g. { "app-shop.html": { "currency": "EUR" } }.');
    }
    const given = (input ?? {}) as Record<string, unknown>;
    const byId = new Map(components.map(c => [c.id, c]));
    const nameOf = new Map(planned.map(p => [p.componentId, p.registeredAs]));
    const appIds = new Set(components.filter(c => c.type === 'app').map(c => c.id));
    /** An app reference as the installed app's owner/file, or a problem naming what it should name. */
    const resolveRef = (where: string, id: string): { ok: true; value: string } | { ok: false; problem: string } => appIds.has(id)
        ? { ok: true, value: `${deps.owner}/${nameOf.get(id) ?? id}` }
        : { ok: false, problem: `${where} names "${id}" with $app, which is not an app of this package (its apps: ${[...appIds].join(', ') || 'none'})` };

    const unknownIds = Object.keys(given).filter(id => !byId.has(id));
    if (unknownIds.length) {
        return refuse(400, 'INVALID_INPUT', `config names parts this package does not have: ${unknownIds.join(', ')}. Its parts: ${components.map(c => c.id).join(', ')}.`);
    }

    const entries: ConfigPlanEntry[] = [];
    const problems: string[] = [];
    for (const comp of components) {
        const values = given[comp.id];
        if (values !== undefined && (values === null || typeof values !== 'object' || Array.isArray(values))) {
            problems.push(`${comp.id}: its config must be an object of field: value`);
            continue;
        }
        const vals: Record<string, unknown> = { ...((values ?? {}) as Record<string, unknown>) };
        const refProblems: string[] = [];
        for (const [k, v] of Object.entries(vals)) {
            const id = appRefOf(v);
            if (!id) continue;
            const r = resolveRef(`${comp.id}.${k}`, id);
            if (r.ok) vals[k] = r.value; else refProblems.push(r.problem);
        }
        if (refProblems.length) { problems.push(...refProblems); continue; }
        const registeredAs = nameOf.get(comp.id) ?? comp.id;

        if (comp.type === 'app') {
            const parsed = parseAppConfigSchema(comp.content);
            if (parsed && 'error' in parsed) { problems.push(`${comp.id}: the app's config declaration cannot be used: ${parsed.error}`); continue; }
            if (!parsed) {
                if (values !== undefined) problems.push(`${comp.id}: this app declares no config`);
                continue;
            }
            const checked = checkAppConfigValues(parsed.schema, vals);
            if (!checked.ok) { problems.push(`${comp.id}: ${checked.errors.join('; ')}`); continue; }
            entries.push({
                componentId: comp.id, type: 'app', registeredAs, schema: parsed.schema,
                values: vals as AppConfigValues, missing: configMissing(parsed.schema, vals as AppConfigValues),
            });
            continue;
        }

        if (comp.type === 'extension') {
            const decl = extensionFields(comp.content, deps.config, deps.owner);
            if (!decl) {
                if (values !== undefined) problems.push(`${comp.id}: the extension's manifest does not build, so its config cannot be checked`);
                continue;
            }
            if (decl.fields.length === 0 && values === undefined && Object.keys(decl.appRefDefaults).length === 0) continue;
            const foreign = Object.keys(vals).filter(k => !decl.fields.includes(k));
            if (foreign.length) {
                problems.push(`${comp.id}: the extension does not declare ${foreign.join(', ')}${decl.fields.length ? ` (it declares ${decl.fields.join(', ')})` : ' (it declares no config)'}`);
                continue;
            }
            // A host field's answer joins this install's fetch allowlist, so it is one hostname and
            // nothing else, checked here before anything registers (extension-network-hosts.ts).
            const hostProblems: string[] = [];
            const normalized = { ...vals };
            // A manifest default that names an app of the package is written as that app's installed name.
            for (const [field, id] of Object.entries(decl.appRefDefaults)) {
                if (normalized[field] !== undefined) continue;
                const r = resolveRef(`${comp.id}.${field} (its default)`, id);
                if (r.ok) normalized[field] = r.value; else hostProblems.push(r.problem);
            }
            for (const { field } of decl.hostFields) {
                if (vals[field] === undefined) continue;
                const parsed = parseHostFieldValue(vals[field]);
                if (parsed.ok) normalized[field] = parsed.value;
                else hostProblems.push(`${comp.id}.${field} is a host field: ${parsed.message}`);
            }
            if (hostProblems.length) { problems.push(...hostProblems); continue; }
            const secretsGiven = decl.secretFields.filter(k => vals[k] !== undefined && vals[k] !== '');
            if (secretsGiven.length && !getEncryptionKey(deps.config)) {
                return refuse(503, 'ENCRYPTION_NOT_CONFIGURED',
                    `${comp.id}: this node has no encryption key, so the secret field${secretsGiven.length > 1 ? 's' : ''} ${secretsGiven.join(', ')} cannot be stored. The operator sets AIMEAT_ENCRYPTION_KEY.`);
            }
            entries.push({
                componentId: comp.id, type: 'extension', registeredAs, fields: decl.fields, secretFields: decl.secretFields,
                hostFields: decl.hostFields, values: normalized, unsetSecrets: decl.secretFields.filter(k => vals[k] === undefined || vals[k] === ''),
            });
            continue;
        }

        if (values !== undefined) problems.push(`${comp.id}: a ${comp.type} part takes no config`);
    }

    if (problems.length) {
        return refuse(400, 'INVALID_INPUT', `The install's config does not fit the package: ${problems.join('. ')}.`);
    }
    const missingCount = entries.reduce((n, e) => n + (e.type === 'app' ? e.missing.length : 0), 0);
    return { ok: true, entries, missingCount };
}

/** The refusal for required app fields left empty, naming each one with what it is for. */
export function missingConfigMessage(plan: { entries: ConfigPlanEntry[] }): string {
    const lines = plan.entries.flatMap(e => e.type === 'app'
        ? e.missing.map(m => `${e.componentId}.${m.field}${m.description ? ` (${m.description})` : ''}`)
        : []);
    return `The package needs config the install did not give: ${lines.join(', ')}. `
        + 'Ask for these values and install again with config: { "<component id>": { "<field>": value } }. Nothing was installed.';
}

/**
 * An extension component's config as it is stored: the manifest's own values, then what the owner
 * had before (an update keeps the owner's config), then what this install was given. Secret fields
 * are encrypted, and a stored secret the new config does not repeat is carried forward. Null when a
 * secret must be stored and the node has no encryption key.
 */
export function mergeExtensionConfig(
    extensionName: string,
    built: Record<string, unknown>, given: Record<string, unknown> | undefined,
    previous: Record<string, unknown> | undefined, nodeConfig: AimeatConfig,
): Record<string, unknown> | null {
    const carried = Object.fromEntries(Object.entries(previous ?? {})
        .filter(([k]) => !EXTENSION_RESERVED_KEY.test(k) && k in built));
    // What the installer typed is a value, never a ciphertext: only this node mints those.
    const { config: cleanGiven } = stripClientEncryptedValues(given);
    // The installer's shared vault secrets are their decision, kept across a package update
    // (services/extension/shared-vault-secrets.ts); a package's values cannot set them.
    const merged = carrySharedVaultSecrets({ ...built, ...carried, ...(cleanGiven ?? {}) }, previous);
    return prepareSecretConfigForWrite(merged, previous, getEncryptionKey(nodeConfig), { extension: extensionName });
}

/** The plan as a dry run and an install answer show it: what each part asks for, never a secret. */
export function configPreview(plan: { entries: ConfigPlanEntry[] }): Array<Record<string, unknown>> {
    return plan.entries.map(e => e.type === 'app'
        ? { component_id: e.componentId, type: 'app', registered_as: e.registeredAs, schema: e.schema, given: Object.keys(e.values), missing: e.missing }
        : { component_id: e.componentId, type: 'extension', registered_as: e.registeredAs, fields: e.fields, secret_fields: e.secretFields,
            ...(e.hostFields.length ? { host_fields: e.hostFields } : {}),
            given: Object.keys(e.values), unset_secrets: e.unsetSecrets });
}
