/**
 * @file src/services/extension/package-part-config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config the manifest of a package's extension part gives, read from the package. It is
 *   what tells the package's own value of a field from one the installing account gave, for a record that
 *   carries no complete mark of what its owner set (owner-config.ts OWNER_SET_COMPLETE_KEY): the snapshot
 *   a start of the node keeps of such a record holds the installed values, so it tells nothing.
 *
 *   A default that names an app of the package, `{ "$app": id }`, is given under the app's installed name,
 *   as the install writes it.
 * @structure ManifestConfig · installedDefault(value, apps) · manifestConfigOf(content, who) ·
 *   packagePartConfig(storage, config, ext)
 * @usage
 *   const part = await packagePartConfig(storage, config, ext);   // null: no part of a package install
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, H-1).
 */
import type { AimeatConfig } from '../../config.js';
import type { ExtensionRecord, Storage } from '../../storage/interface.js';
import { stableStringify } from '../../utils/stable-json.js';
import { appRefOf, extensionPartsOf } from './component-content.js';
import { buildExtensionRecordFromManifest } from './manifest.js';

type Config = Record<string, unknown>;

/** The installing account and the installed name of each app component of the install. */
export interface InstalledApps { owner: string; appNames?: ReadonlyMap<string, string> }

/** The version and the config a manifest gives. */
export interface ManifestConfig { version: string; config: Config }

/** A manifest's value as the install stores it: a reference to an app of the package under its installed name. */
export function installedDefault(value: unknown, apps: InstalledApps): unknown {
    const app = appRefOf(value);
    return app ? `${apps.owner}/${apps.appNames?.get(app) ?? app}` : value;
}

/** What the manifest of an extension part gives, or null when it does not build. */
export function manifestConfigOf(content: string, who: InstalledApps & { config: AimeatConfig }): ManifestConfig | null {
    const { manifest, scripts } = extensionPartsOf(content);
    const built = buildExtensionRecordFromManifest(manifest ?? '', scripts ?? {}, who.config, who.owner, new Date().toISOString(), false);
    if (!built.ok) return null;
    const config = Object.fromEntries(Object.entries(built.record.config ?? {}).map(([k, v]) => [k, installedDefault(v, who)]));
    return { version: built.record.version, config };
}

/**
 * The config the package gives the extension `ext`, or null when `ext` is no part of a package install.
 * A part whose package version cannot be read gives an empty config. When the owner has deployed other
 * code than the package's, only the values that are the same in both are the package's.
 */
export async function packagePartConfig(storage: Storage, config: AimeatConfig, ext: ExtensionRecord): Promise<Config | null> {
    // An install names its parts without a namespace; `<owner>/<name>` is a direct install.
    if (ext.name.includes('/')) return null;
    const { instances } = await storage.listInstances({ owner: ext.installedBy, limit: 1000 });
    const isPart = (c: { type: string; registeredAs: string }) => c.type === 'extension' && c.registeredAs === ext.name;
    const instance = instances.find(i => i.installedComponents.some(isPart));
    if (!instance) return null;
    const id = instance.installedComponents.find(isPart)!.componentId;
    const pkg = await storage.getPackageByGroupAndVersion(instance.packageGroupId, instance.packageVersion);
    const content = pkg?.components.find(c => c.id === id)?.content;
    const appNames = new Map(instance.installedComponents.filter(c => c.type === 'app').map(c => [c.componentId, c.registeredAs]));
    const given = content === undefined ? null : manifestConfigOf(content, { config, owner: ext.installedBy, appNames });
    if (!given) return {};
    if (given.version === ext.version) return given.config;
    return Object.fromEntries(Object.entries(given.config).filter(([k, v]) => k in ext.config && stableStringify(ext.config[k]) === stableStringify(v)));
}
