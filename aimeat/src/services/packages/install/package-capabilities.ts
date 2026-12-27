/**
 * @file src/services/packages/install/package-capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a package will be able to do on the node that installs it, read from its
 *   components before anything registers: the summary a person approves (package sale design, T1).
 *
 *   Installing a package is running its author's code on your node and pointing your AI at its text.
 *   The summary names, per part:
 *   - an EXTENSION: its actions, whether its scripts call out to the internet, start AI jobs (billed
 *     to the installer), send email or take payments, the workspaces it reads or writes, the hosts it
 *     names as an AI provider, the secrets it asks for and the jobs it schedules;
 *   - an APP: the permissions it asks for when it opens (its `aimeat-scopes` meta tag, or the
 *     default every app asks for);
 *   - a CORTEX: its library files and the structure locks it sets;
 *   - a SKILL: its name, the instructions the installer's AI will read, and whether the set install
 *     shares it with the members of the organism the set makes (`visible_to`);
 *   - a MEMORY part: the keys it writes into the installer's memory;
 *   - a FUNCTION part: the AI function it makes in the installer's account, which their AI and agents
 *     run at their cost (`function:<name>`).
 *
 *   `items` is the same summary as a flat list of plain strings, and `hash` the sha256 of that list
 *   sorted. An approval records the hash; an update whose items include one the approved list did not
 *   is a widening (widenedItems), which waits for the owner (package sale design, T7).
 * @structure CODE_COMPONENT_TYPES · PackageCapabilities · packageCapabilities() · widenedItems()
 * @usage
 *   const caps = packageCapabilities(pkg.components, config, owner);
 *   if (caps.carriesCode) ...   // an extension, app, cortex, skill or function part
 * @version-history
 *   2026-12-26 — An extension's `person_data` is a capability (`extension:<c>:person-data:<area>`), so an
 *     update that adds an area waits for the owner. A part without the block keeps its items and hash.
 *   2026-12-22 — An app that moves from storage:read to the word for one data package is no widening.
 *   2026-12-17 — A function part is a capability (`function:<name>`) and counts as code, so an agent
 *     without packages:install-code asks the owner, and an update that adds one waits for them. The
 *     types that are code are one set, CODE_COMPONENT_TYPES, which package-migrate.ts reads too
 *     (security review portion 28, F-4e2821abe0, coherence C5).
 *   2026-12-14 — A skill that asks to be visible to its set's organism says so (`visible_to`), so the
 *     owner sees who else will read it (fourth chat walk C5). It adds no item: an update never shares.
 *   2026-12-14 — An extension's `workspace.structure` is a capability (`extension:<c>:workspace-structure`),
 *     so an update that adds it asks the installer again.
 *   2026-12-03 — An extension component's content is read by extension/component-content.ts, which puts its `shared` code before each script (app catalogue, B10).
 *   v1.4.1 — 2026-10-27 — widenedItems reports `extension:<c>:network-any-host` when an update drops
 *     every host item of an extension that keeps network access, so an auto-update that removes a
 *     host allowlist waits for the owner (secaudit2026oct26).
 *   v1.4.0 — 2026-10-09 — An extension's `network.host_fields` are capabilities
 *     (`extension:<c>:network-host-field:<field>`): the approval names the field whose value the
 *     installer sets, never the value. `network_hosts` lists only the author's fixed hosts.
 *   v1.3.0 — 2026-10-08 — An extension's `workspace.rows` and `network.hosts` are capabilities
 *     (`extension:<c>:workspace-rows`, `extension:<c>:network-host:<host>`), shown at approval.
 *   v1.2.0 — 2026-10-05 — An extension's network, ai, email and payments come from
 *     capabilitiesOfRecord, the list the sandbox now enforces; the regex for `ctx.fetch(` and the like
 *     missed an aliased call, which the sandbox then ran (secaudit 2026-10, PKG-3). An app's scopes come from appScopesOf (protected-resource.ts), the reading
 *     every grant uses. The regex here read the whole page and preferred a name-first tag, so an app
 *     with two tags, or one past 64 KB, showed the owner one list and got another (secaudit 2026-10,
 *     PKG-4).
 *   v1.1.0 — 2026-10-02 — An app's carried tools are capabilities (`app:<c>:tool:<name>`): an update that adds one asks again.
 *   v1.0.0 — 2026-10-02 — Initial (package sale design, phase 2).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { PackageComponent, PackageComponentType } from '../../../storage/interface.js';
import { buildExtensionRecordFromManifest } from '../../extension/manifest.js';
import { extensionPartsOf } from '../../extension/component-content.js';
import { WORKSPACE_DECLARATION_KEY } from '../../extension/workspace-declaration.js';
import { areaId, areasOf, personDataOf, type PersonArea } from '../../extension/person-data-declaration.js';
import { AI_PROVIDER_DECLARATION_KEY } from '../../extension-record/ai-provider-declaration.js';
import { SECRET_KEYS_FIELD } from '../../extension-record/secrets.js';
import { cortexComponentsOf } from '../../component-memory/package-component-collisions.js';
import { memoryComponentEntries } from '../../component-memory/package-memory-component.js';
import { skillComponentName, skillOrganismRequestOf } from '../../component/package-skill-component.js';
import { appScopesOf } from '../../subdomain/protected-resource.js';
import { beyondGrant } from '../../app-record/grant-scopes.js';
import { capabilitiesOfRecord, declaredHostsOf } from '../../extension-record/capability-declaration.js';
import { hostFieldsOf, type NetworkHostField } from '../../extension-record/network-hosts.js';
import { functionComponentName } from '../../component/package-function-component.js';

/**
 * The component types that are code or instructions: what an approval of a package covers, and what a
 * caller may not bring in on its own (package-approvals.ts codeInstallRefusal, package-migrate.ts for
 * supplied content). One set, so a new type is code in every path at once.
 */
export const CODE_COMPONENT_TYPES: ReadonlySet<PackageComponentType> = new Set<PackageComponentType>(['extension', 'app', 'cortex', 'skill', 'function']);

export interface ExtensionCapabilities {
  component: string; name: string; actions: string[];
  network: boolean; ai: boolean; email: boolean; payments: boolean;
  /** `rows`: appends to the row spaces that name it, also on a schedule (manifest workspace.rows).
   *  `structure`: creates workspaces and adds spaces as the caller (manifest workspace.structure). */
  workspace?: { read: boolean; write: boolean; rows?: boolean; structure?: boolean };
  ai_provider_hosts?: string[];
  /** The only hostnames ctx.fetch may reach (manifest network.hosts). Absent: any public address. */
  network_hosts?: string[];
  /** Config fields whose value the installer sets as one more host (manifest network.host_fields). */
  network_host_fields?: NetworkHostField[];
  secrets: string[];
  schedules: string[];
  /** What it keeps and reads of the person it runs for (manifest person_data). Each person allows it themselves. */
  person_data?: PersonArea[];
}

export interface PackageCapabilities {
  extensions: ExtensionCapabilities[];
  /** `tools`: the tools the app offers agents, as the package carries them (package-app-tools.ts). */
  apps: Array<{ component: string; name: string; scopes: string[]; declared: boolean; tools?: string[] }>;
  cortexes: Array<{ component: string; name: string; libs: number; schema_locks: string[] }>;
  /** `visible_to`: the set install shares the skill with the members of this organism of its set (the
   *  key, or null for the set's only one; package-skill-component.ts skillOrganismRequestOf). Absent: the owner's alone. */
  skills: Array<{ component: string; name: string; visible_to?: { organism: string | null } }>;
  memory: Array<{ component: string; keys: string[] }>;
  /** AI functions the install makes in the installer's account, by the name each is made under. */
  functions?: Array<{ component: string; name: string }>;
  /** Parts that carry data the node reads but no code: csm, msm, translation. */
  other: Array<{ component: string; type: string }>;
}

export interface CapabilitySummary {
  capabilities: PackageCapabilities;
  /** The same summary as plain strings, sorted. */
  items: string[];
  /** sha256 of `items`, what an approval records. */
  hash: string;
  /** True when a part is code or instructions: a type in CODE_COMPONENT_TYPES. */
  carriesCode: boolean;
}

function extensionCapabilities(comp: PackageComponent, config: AimeatConfig, owner: string): ExtensionCapabilities | null {
  const parsed = extensionPartsOf(comp.content);
  const built = buildExtensionRecordFromManifest(parsed.manifest ?? '', parsed.scripts ?? {}, config, owner, new Date().toISOString(), false);
  if (!built.ok) return null;
  const rec = built.record;
  // The list the sandbox enforces (services/extension-record/capability-declaration.ts), so the approval
  // shows exactly what the scripts will be allowed to do.
  const can = capabilitiesOfRecord(rec);
  const cfg = (rec.config ?? {}) as Record<string, unknown>;
  // The author's fixed hosts, and the fields the installer answers: never a field's value, which
  // differs per install and would make one bundle's approval differ per buyer.
  const declaredHosts = declaredHostsOf(cfg);
  const hostFields = hostFieldsOf(cfg);
  const ws = cfg[WORKSPACE_DECLARATION_KEY] as { read?: boolean; write?: boolean; rows?: boolean; structure?: boolean } | undefined;
  const ap = cfg[AI_PROVIDER_DECLARATION_KEY] as { hosts?: string[] } | undefined;
  const schedules = Array.isArray(cfg.__schedules) ? (cfg.__schedules as Array<Record<string, unknown>>) : [];
  const personData = areasOf(personDataOf(cfg));
  return {
    component: comp.id,
    name: rec.name,
    actions: rec.actions.map(a => a.id).sort(),
    network: can.network,
    ai: can.ai,
    email: can.email,
    payments: can.payments,
    // `structure` only when declared, so an approval recorded before it keeps its exact shape.
    ...(ws && (ws.read || ws.write || ws.rows || ws.structure) ? { workspace: { read: !!ws.read, write: !!ws.write, rows: !!ws.rows, ...(ws.structure ? { structure: true } : {}) } } : {}),
    ...(can.hosts ? { network_hosts: [...(declaredHosts ?? [])] } : {}),
    ...(hostFields.length ? { network_host_fields: hostFields } : {}),
    ...(ap?.hosts?.length ? { ai_provider_hosts: [...ap.hosts].sort() } : {}),
    secrets: (Array.isArray(cfg[SECRET_KEYS_FIELD]) ? cfg[SECRET_KEYS_FIELD] as string[] : []).slice().sort(),
    schedules: schedules.map(s => `${String(s.action ?? s.action_id ?? s.id ?? '')}@${String(s.cron ?? '')}`).sort(),
    // Only when declared, so an approval recorded before keeps its exact shape and hash.
    ...(personData.length ? { person_data: personData } : {}),
  };
}

/** What the package's components will be able to do once installed. Reads only. */
export function packageCapabilities(components: PackageComponent[], config: AimeatConfig, owner: string): CapabilitySummary {
  const caps: PackageCapabilities = { extensions: [], apps: [], cortexes: [], skills: [], memory: [], other: [] };
  for (const comp of components) {
    switch (comp.type) {
      case 'extension': {
        const ext = extensionCapabilities(comp, config, owner);
        // A manifest the builder refuses is refused again at install, with its own reason.
        if (ext) caps.extensions.push(ext);
        else caps.extensions.push({ component: comp.id, name: comp.label, actions: [], network: false, ai: false, email: false, payments: false, secrets: [], schedules: [] });
        break;
      }
      case 'app': {
        const meta = comp.meta as { app?: { name?: string; tools?: Array<{ name?: unknown }> } } | undefined;
        const tools = (Array.isArray(meta?.app?.tools) ? meta.app.tools : []).map(t => String(t?.name ?? '')).filter(Boolean).sort();
        caps.apps.push({ component: comp.id, name: meta?.app?.name ?? comp.label, ...appScopesOf(comp.content), ...(tools.length ? { tools } : {}) });
        break;
      }
      case 'cortex': {
        const { libs, components: parts } = cortexComponentsOf(comp.content);
        caps.cortexes.push({
          component: comp.id, name: comp.label, libs: Object.keys(libs).length,
          schema_locks: parts.filter(p => p.type === 'schema' && typeof p.key_pattern === 'string').map(p => p.key_pattern as string).sort(),
        });
        break;
      }
      case 'skill': {
        const toOrganism = skillOrganismRequestOf(comp.meta);
        caps.skills.push({ component: comp.id, name: skillComponentName(comp.content) ?? comp.label, ...(toOrganism ? { visible_to: toOrganism } : {}) });
        break;
      }
      case 'function': {
        // A body that does not parse is refused at install with its own reason; its id names it here.
        (caps.functions ??= []).push({ component: comp.id, name: functionComponentName(comp.content) ?? comp.id });
        break;
      }
      case 'memory': {
        let keys: string[];
        try { keys = memoryComponentEntries(comp.content, comp.id).map(e => e.key).filter((k): k is string => typeof k === 'string').sort(); }
        // eslint-disable-next-line aimeat/no-silent-catch -- a body the registrar cannot read is refused there, with its own reason
        catch { keys = []; }
        caps.memory.push({ component: comp.id, keys });
        break;
      }
      default:
        caps.other.push({ component: comp.id, type: comp.type });
    }
  }

  const items: string[] = [];
  for (const e of caps.extensions) {
    items.push(`extension:${e.component}`);
    for (const a of e.actions) items.push(`extension:${e.component}:action:${a}`);
    if (e.network) items.push(`extension:${e.component}:network`);
    if (e.ai) items.push(`extension:${e.component}:ai`);
    if (e.email) items.push(`extension:${e.component}:email`);
    if (e.payments) items.push(`extension:${e.component}:payments`);
    if (e.workspace?.read) items.push(`extension:${e.component}:workspace-read`);
    if (e.workspace?.write) items.push(`extension:${e.component}:workspace-write`);
    if (e.workspace?.rows) items.push(`extension:${e.component}:workspace-rows`);
    if (e.workspace?.structure) items.push(`extension:${e.component}:workspace-structure`);
    for (const h of e.network_hosts ?? []) items.push(`extension:${e.component}:network-host:${h}`);
    for (const f of e.network_host_fields ?? []) items.push(`extension:${e.component}:network-host-field:${f.field}`);
    for (const h of e.ai_provider_hosts ?? []) items.push(`extension:${e.component}:ai-host:${h}`);
    for (const s of e.secrets) items.push(`extension:${e.component}:secret:${s}`);
    for (const s of e.schedules) items.push(`extension:${e.component}:schedule:${s}`);
    for (const a of e.person_data ?? []) items.push(`extension:${e.component}:person-data:${areaId(a)}`);
  }
  for (const a of caps.apps) {
    items.push(`app:${a.component}`);
    for (const s of a.scopes) items.push(`app:${a.component}:scope:${s}`);
    // A tool an agent may call is a capability: an update that adds one asks the installer again.
    for (const t of a.tools ?? []) items.push(`app:${a.component}:tool:${t}`);
  }
  for (const c of caps.cortexes) { items.push(`cortex:${c.component}`); for (const k of c.schema_locks) items.push(`cortex:${c.component}:lock:${k}`); }
  // A skill's `visible_to` is shown but is no item: only a set install shares it, and it shows its own
  // plan first (install/internal/set-skills.ts). An update never changes a skill's visibility, so the field is
  // not a widening that would hold an automatic update for the owner.
  for (const s of caps.skills) items.push(`skill:${s.name}`);
  for (const m of caps.memory) for (const k of m.keys) items.push(`memory:${k}`);
  for (const f of caps.functions ?? []) items.push(`function:${f.name}`);
  items.sort();
  const hash = createHash('sha256').update(items.join('\n')).digest('hex');
  const carriesCode = components.some(c => CODE_COMPONENT_TYPES.has(c.type));
  return { capabilities: caps, items, hash, carriesCode };
}

/**
 * Is this item an app's word for one data package, when the owner approved storage:read for the same
 * app? The word opens a part of what was approved, so the update narrows the app (beyondGrant holds the
 * same rule for the app's grant).
 */
function isNarrowerRead(approved: readonly string[], item: string): boolean {
  const m = /^(app:.+?:scope:)(.+)$/.exec(item);
  if (!m) return false;
  const held = approved.filter(i => i.startsWith(m[1]!)).map(i => i.slice(m[1]!.length));
  return beyondGrant(held, [m[2]!]).length === 0;
}

/**
 * The items of `next` that `approved` did not have: what an update would add.
 *
 * A host allowlist is a restriction, written as positive items (network-host, network-host-field), so
 * its loss adds no item of its own: an extension that keeps `network` and drops every host item can
 * reach any public address. That loss is reported as `extension:<c>:network-any-host`. It is derived
 * here rather than listed by packageCapabilities, so every approval recorded before keeps its exact
 * item list and an extension that never had a host list is not a widening (secaudit2026oct26).
 */
export function widenedItems(approved: string[], next: string[]): string[] {
  const had = new Set(approved);
  const added = next.filter(i => !had.has(i) && !isNarrowerRead(approved, i));
  const restricted = (items: Iterable<string>, c: string) =>
    [...items].some(i => i.startsWith(`extension:${c}:network-host:`) || i.startsWith(`extension:${c}:network-host-field:`));
  const nextSet = new Set(next);
  for (const item of next) {
    const m = /^extension:(.+):network$/.exec(item);
    if (m && restricted(had, m[1]!) && !restricted(nextSet, m[1]!)) added.push(`extension:${m[1]}:network-any-host`);
  }
  return added;
}
