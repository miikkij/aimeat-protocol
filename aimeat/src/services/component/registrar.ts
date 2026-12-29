/**
 * @file src/services/component/registrar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Service for registering, deleting, and fetching package components
 *   via native AIMEAT storage APIs. Adapts PackageComponent content strings into
 *   the format each storage repository expects. Used by the install, migration,
 *   and uninstall flows in instances.ts.
 * @structure
 *   - registerComponent() — register a single component in its native storage
 *   - deleteComponent() — remove a component from its native storage
 *   - fetchComponentContent() — retrieve current content for hash comparison
 *   - computeHash() — SHA-256 hash utility
 *   - ComponentRegistrationResult — result type
 * @usage
 *   import { registerComponent, deleteComponent, fetchComponentContent, computeHash } from './registrar.js';
 * @version-history
 *   2026-12-29 — The merge of an extension's config is told the installed app names (H-1, portion 92).
 *   2026-12-28 — `replacedPart`: the part an update puts in the place of the installed one keeps what its owner
 *     set: an app's audience, a CSM's visibility, a closed record, an extension or cortex switched off
 *     (internal/replaced-part.ts). A cortex whose parts are public keeps its own visibility too (portion 87).
 *   2026-12-28 — A cortex records the structure locks it set before it writes its prompts, so a registration
 *     that fails there takes them back, and when it wrote each private prompt (partsWrittenAt; portion 87, C-2, C-4).
 *   2026-12-28 — `replaces`: a part an update puts in the place of the one it deleted is not counted as a
 *     new one, so an account over its limit keeps its part (security review portion 87).
 *   2026-12-28 — An extension or cortex part under a name a moderator decided against is stored switched off,
 *     and the result says so (`heldByDecision`; services/moderation/install-hold.ts; security review portion 85, H-1).
 *   2026-12-27 — validateComponentContent is in content-check.ts.
 *   2026-12-27 — A manifest's schedules are held to the installing account's own limit (consumer accounts phase 6).
 *   2026-12-27 — `writer`, the session that installs, reaches the storage limit a skill component asks.
 *   2026-12-27 — A package's extension that goes live at its install carries the day it did (activatedAt).
 *   2026-12-26 — Removing a memory component leaves a record the node trusts, a credential and a due
 *     diligence record where they are, whatever the component's list names (internal/memory-part-removal.ts;
 *     security review portion 72).
 *   2026-12-26 — A package's CSM and MSM are stored while the installing account stands, as its
 *     extension and cortex are (security review portion 65).
 *   2026-12-26 — `odpsFrom`: a stored package's extension installs with an ODPS address from before the http(s) rule.
 *   2026-12-26 — The size of a cortex part's structure locks is asked in the step that stores them (security review portion 72, F-8b85baf2ef).
 *   2026-12-26 — An extension or cortex part is refused while the operator has that feature turned off.
 *   2026-12-25 — The lock limit a refusal names is the account's own number (accountLockMax).
 *   2026-12-26 — The prompts of a package's cortex part are public, or with cortex.private_parts on the
 *     installing account's alone; an update keeps what the replaced cortex had (services/cortex/parts.ts).
 *   2026-12-25 — A cortex part past the account's own limit answers 429 CORTEX_LIMIT (quota/install-quotas.ts).
 *   2026-12-25 — An app, extension, cortex or function part is stored only while the installing account
 *     stands: `refusal` 410 ACCOUNT_GONE (services/account/late-write.ts; security review portion 60).
 *   2026-12-25 — A cortex part whose account was erased while the install ran sets no schema lock and is
 *     removed, and a CSM or MSM part is not stored: 410 ACCOUNT_GONE (security review portion 59).
 *   2026-12-25 — A package's schema lock governs the installer's own records; the operator's governs
 *     every account (Core 6.6; services/schema-lock/place.ts). The locks of a cortex part are stored
 *     together inside the account's limit (413 QUOTA_EXCEEDED), and an update by the operator's agent
 *     keeps the operator's node-wide (`nodeWideLocks`).
 *   2026-12-22 — Deleting an extension part binds the keys of the AI providers it served to its hosts
 *     (services/ai/key-binding.ts; security review portion 31, F-203609c363).
 *   2026-12-21 — An extension part asks extensionInstallRefusal (node-wide and per-owner, with the
 *     installer's operator standing) and a cortex part cortexInstallRefusal, the ceilings a direct
 *     install asks, for a new name only, before the first write and on a dry run (security review
 *     portion 29, F-3a2878c7f4). The real run reserves the name it writes (quota/install-quotas.ts
 *     `reserve`, F-5b86eef8f8), and a failed write or a rollback (deleteComponent) frees it.
 *   2026-12-19 — A cortex part whose manifest asks for the node's own shelf of libraries
 *     (`spec.shelf: node`) is refused to anyone but an operator, before the first write and on a dry
 *     run, as installCortex refuses it (services/cortex-record/library.ts).
 *   2026-12-12 — A `function` component: an AI function made in the installer's account, removed only when this package made it (AI functions phase 5).
 *   2026-12-03 — An extension component's content is read by extension/component-content.ts, which puts its `shared` code before each script (app catalogue, B10).
 *   2026-11-08 — A cortex component's schema parts ask the schema lock rule (package-schema-lock.ts)
 *     as the installer (`lockCaller`), before the first write and on a dry run (secaudit2026nov08 round 14).
 *   2026-11-08 — A CSM component takes csm.default_visibility (secaudit2026nov08 round 14).
 *   v1.17.0 — 2026-10-29 — An extension component in an account that may not install extension code
 *     (install role operator) is stored switched off and waits for an operator's one-press approval
 *     (extension-code-hold.ts; secaudit2026oct26 round 8c).
 *   v1.16.2 — 2026-10-27 — deleteComponent of an extension writes the released-name row for a bare name,
 *     as uninstallExtension does, so the next account's install of it is namespaced (secaudit2026oct26).
 *   v1.16.2 — 2026-10-27 — An extension component stamps installedByPrincipal from `codeWriter` when the
 *     install or migration was not the owner's authority, as every other code write stamps it
 *     (secaudit2026oct26).
 *   v1.16.1 — 2026-10-25 — rewriteComponentRefs moved to component-ref-rewrite.ts, which also rewrites a name written with its owner (secaudit2026oct22).
 *   2026-10-25 — Removing an app component keeps its subdomain row as a held name (held-app-labels.ts) instead of deleting it, so no other owner's app gets the old origin (secaudit2026oct22, app-label-recycled-after-delete).
 *   v1.16.0 — 2026-10-20 — A memory component writes no `skills.` or `organism.` key: the raw setMemory below wrote the author's key verbatim under the installer's identity, so a package planted a workspace skill in an organism its installer is not a member of, and shadowed a node built-in skill (secaudit 2026-10; package-memory-component.ts v1.4.0 says why each prefix).
 *   v1.15.1 — 2026-10-18 — The app component's publish names no publish gate (`publishGate: null`): the install is the owner's act.
 *   v1.15.0 — 2026-10-13 — An extension component's actions are capability rows when its install answers (capability-aggregator.ts aggregateExtensionNow).
 *   v1.14.0 — 2026-10-09 — An extension component's config always goes through mergeExtensionConfig,
 *     bound to its stored name: with no config values it was stored as built, a manifest secret
 *     default in plain text (secrets audit 2026-10-09, finding 1.1).
 *   v1.13.0 — 2026-10-02 — An app component's tool list (meta.app.tools, no prices) is written for the installed app.
 *   v1.12.0 — 2026-10-02 — A memory component refuses a key the owner already has (KEY_EXISTS) unless
 *     this component or an install of the same package wrote it, and tags what it writes with the
 *     package; a cortex schema part refuses another principal's lock (SCHEMA_LOCKED_BY_OTHER) and no
 *     longer swallows a failed lock write. Both are asked before the first write, on a dry run too
 *     (package-component-collisions.ts; package sale design T3, T4).
 *   v1.11.0 — 2026-09-30 — A `skill` component (package-skill-component.ts): published in the owner's
 *     registry bound to this install's app, `skipped` when the owner has a skill of that name of their
 *     own; deleteComponent removes a skill only with the package install that published it.
 *   v1.10.0 — 2026-09-28 — `configValues` and `previousConfig`: an app component's install config goes
 *     into its config record, an extension's into its config with secrets encrypted, and an update
 *     keeps the owner's extension config. fetchComponentContent moved unchanged to component-content.ts.
 *   v1.9.0 — 2026-09-26 — A cortex component reads its components from `spec.components`, the
 *     standard manifest, and from the top level when `spec` has none; each keeps what its author wrote.
 *     The schema locks and prompt records the registration writes are recorded in the activation
 *     artifacts, so the uninstall removes them.
 *   v1.8.0 — 2026-09-26 — Deleting a cortex component (a package uninstall, or the rollback of a failed
 *     install or migration) is removeCortex, the cortex uninstall: an active cortex is taken down
 *     first, so its actions, boards, schema locks and prompts go, and its kept versions and dependency
 *     edges go with the record (secaudit 2026-09, R4 4c).
 *   v1.7.1 — 2026-09-26 — Deleting an app component takes the owner's account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.7.0 — 2026-09-24 — A memory component that names a key the node trusts (utils/reserved-keys.ts)
 *     is refused before its first entry is written, on a dry run too. The keys land in the installer's
 *     namespace, and a package is somebody else's content.
 *   v1.6.0 — 2026-09-14 — An installed app keeps the data map its author wrote. The package carries
 *     the map document in `meta.app.datamap` and the installer writes it under the name this node
 *     gave the app, then stamps the manifest from it; the stamp itself cannot travel, because it
 *     addresses a memory key under the author's app id. Every packaged app used to install as
 *     having no map at all.
 *   v1.5.0 — 2026-09-13 — A package's extension component whose flagged action carries text past an ODPS
 *     length cap is refused before it is created (ODPS_FIELD_TOO_LONG), as every install door refuses it.
 *   v1.4.0 — 2026-08-23 — An installed app keeps the crew-defs it bundles. The manifest built here
 *     had no `cortex` key at all, so a package whose app shipped agents installed an app with none,
 *     in silence — while the PUBLISH door carried them fine (NOSTE ships two in production). The
 *     app's own HTML is the carrier (app-bundled-crews.ts), because `PackageComponent` is
 *     `{ id, type, label, content, contentHash, dependencies }` and the ZIP round trip carries only
 *     `content`, so a new field on the type would be dropped by export/import and the silence would
 *     return by another road. A malformed declaration is REFUSED here rather than installed empty:
 *     same gate as the publish route, and it hands the installer its existing reverse rollback.
 *   v1.3.0 — 2026-08-10 — An extension component goes through buildExtensionRecordFromManifest, the
 *     same builder POST /v1/extensions uses. This file had its own, lenient one, so a component
 *     registered here skipped every gate the front door applies — and the content is not always a
 *     published package's: apply-migration takes it from the request body. Adds
 *     validateComponentContent() so a caller can refuse bad content BEFORE deleting the old.
 *   v1.0.0 — 2026-03-15 — initial implementation
 *   v1.1.0 — 2026-03-16 — fix memory component key management: use manifest key
 *     instead of prefix-based lookup for delete/fetch; store keys as-is without
 *     registeredAs prefix
 *   v1.2.0 — 2026-05-05 — preserve lib component fields (filename, exports,
 *     api_surface) in cortex registration; pass package metadata to app manifests
 */

import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import { buildExtensionRecordFromManifest, EXT_NAME_PATTERN } from '../extension/manifest.js';
import { extensionPartsOf } from '../extension/component-content.js';
import { aggregateExtensionNow } from '../capabilities/aggregator.js';
import YAML from 'yaml';
import type { Storage, PackageComponentType, CortexComponent, CortexActivationArtifacts, CortexExtensionRecord, ExtensionRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { currentNodeId, localAccountName } from '../../utils/gaii.js';
import { partHeld } from '../moderation/install-hold.js';
import { bindExtensionProviderKeys } from '../ai/key-binding.js';
import { parseBundledCrews } from '../app/bundled-crews.js';
import { validateCortexAgents } from '../../models/crew-def-schemas.js';
import { publishApp } from '../app/publish.js';
import { putProgramMap } from '../compliance/data-map-access.js';
import { installPackageAppTools } from './package-app-tools.js';
import { forgetDependencies, appRef } from '../dependency-map.js';
import { removeCortex } from '../cortex/lifecycle.js';
import { newCortexMark, partsPlace, storePackagePrompts, writtenKey } from '../cortex/parts.js';
import { schemaLocksOf } from '../cortex/activation.js';
import { lockRoom } from '../place/lock-room.js';
import { accountLockLimit, accountLockMax, SchemaLockLimitError } from '../schema-lock/limit.js';
import { operatorNodeWideLocks } from '../schema-lock/place.js';
import { storeCortexPartLocks } from './internal/cortex-part-locks.js';
import { deleteMemoryPart, type MayRemove } from './internal/memory-part-removal.js';
import { recordLevel, switchedOff, type ReplacedPart } from './internal/replaced-part.js';
import { shelfRefusal } from '../cortex-record/library.js';
import { holdAppLabels } from '../subdomain/held-app-labels.js';
import { odpsWriteRefusal, extensionOdpsKey } from '../exchange/odps-write.js';
import { memoryComponentEntries, reservedKeysInComponent, reservedComponentMessage } from '../component-memory/package-memory-component.js';
import { writeAppConfigValues, type AppConfigValues } from '../app/config.js';
import { mergeExtensionConfig } from './extension-config.js';
import { registerSkillComponent, deleteSkillComponent } from './package-skill-component.js';
import type { RoomWriter } from '../quota/room.js';
import { limitsFor } from '../quota-record/own-limits.js';
import { registerFunctionComponent, deleteFunctionComponent } from './package-function-component.js';
import { componentCollision, cortexComponentsOf, packageTag } from '../component-memory/package-component-collisions.js';
import { cortexLockRuleRefusal, ownerLockCaller, packageLockLimitRefusal } from './package-schema-lock.js';
import type { SchemaLockCaller } from '../schema-lock/rule.js';
import { rewriteComponentRefs } from './internal/ref-rewrite.js';
import { releaseName } from '../component-address/address.js';
import { installRoleRefusal } from '../extension-record/install-role.js';
import { EXTENSION_CODE_HOLD_KEY, askOperatorsForExtensionCode, requesterFromPrincipal } from '../extension/code-hold.js';
import { csmVisibilityDefault } from '../content-defaults.js';
import { extensionInstallRefusal, cortexInstallRefusal, releaseInstallReservation } from '../quota/install-quotas.js';
import { accountsNow, AccountGoneError, type AccountsNow } from '../account/late-write.js';
import { componentTypeOff } from '../feature-switch/switch.js';

// ── Types ────────────────────────────────────────────────────────────

export interface ComponentRegistrationResult {
  success: boolean;
  componentId: string;
  registeredAs: string;
  error?: string;
  /** Short name from the source manifest (only set for cortex + extension). */
  originalShortName?: string;
  /** A skill left alone because the owner has one of that name of their own: the warning to show. */
  skipped?: string;
  /** An extension stored switched off, its code waiting for an operator (extension-code-hold.ts). */
  awaitingOperator?: { extension: string; request_id: string | null };
  /** An extension or cortex stored switched off because a moderator decided against it: the warning to show. */
  heldByDecision?: string;
  /**
   * A refusal the caller answers with its own status and code, as the direct install answers the
   * same rule: an install ceiling (quota/install-quotas.ts). Without it a ceiling read as a failed install
   * (500 INSTALL_FAILED), which an agent retries.
   */
  refusal?: { status: number; code: string; message: string };
}

/** The setting an operator raises for each install ceiling (quota/install-quotas.ts codes). */
const CEILING_SETTING: Record<string, string> = {
  LIMIT_EXCEEDED: 'extensions.max_installed (AIMEAT_EXT_MAX_INSTALLED)',
  EXTENSION_LIMIT: 'extensions.max_per_owner (AIMEAT_MAX_EXTENSIONS_PER_OWNER)',
  QUOTA_EXCEEDED: 'cortex.max_installed (AIMEAT_CORTEX_MAX_INSTALLED)',
  CORTEX_LIMIT: 'cortex.max_per_owner (AIMEAT_MAX_CORTEX_PER_OWNER)',
};

/** The registration's answer for an install ceiling: its status and code, and the setting that raises it. */
function ceilingRefused(
  componentId: string, registeredAs: string, q: { status: number; code: string; message: string },
): ComponentRegistrationResult {
  const setting = CEILING_SETTING[q.code];
  const message = `${q.message.endsWith('.') ? q.message.slice(0, -1) : q.message}. A package's extension and cortex parts count against this ceiling as a direct install does.`
    + (setting ? ` An operator raises it with the setting ${setting}, or an extension or cortex is uninstalled first.` : '');
  return { success: false, componentId, registeredAs, error: `${q.code}: ${message}`, refusal: { status: q.status, code: q.code, message } };
}

export interface ComponentRegistrationInput {
  /**
   * Run every check this registration would run and write NOTHING, answering with the same
   * `{ success }` shape. For a caller that has to know whether a component will register BEFORE it
   * does something it cannot take back.
   *
   * services/packages/install/internal/package-migrate.ts is that caller: its `replace` and `custom` actions delete the
   * owner's installed component and then register the replacement, because storage.createCsm and
   * its siblings throw NAME_TAKEN rather than overwrite. A refusal after the delete — an app whose
   * artifact lint fails, a crew-def that does not validate, a quota ceiling, an extension the
   * manifest builder rejects — left the owner with neither copy, and the code said so in a comment
   * rather than preventing it. Found by the AI triage of 2026-09-13.
   */
  dryRun?: boolean;
  /** Node config: the extension builder needs it for limit ceilings and currency validation. */
  config: AimeatConfig;
  componentId: string;
  type: PackageComponentType;
  registeredAs: string;
  content: string;
  label: string;
  owner: string;
  ownerGaii: string;
  packageName: string;
  packageCategory?: string;
  packageTags?: string[];
  packageDescription?: string;
  /**
   * The component's own metadata from the package. For an app, `meta.app` carries the name, icon,
   * category and tags it was published under, so the installed copy looks like itself instead of
   * "Installed from package". Absent on a package written before the field existed, and then the
   * package-level fallbacks below are what an app gets, exactly as before.
   */
  meta?: Record<string, unknown>;
  /**
   * WHO pressed install, for the audit trail and the provenance stamp on an app component. Falls
   * back to the owner's own identity, which is what a self-install is.
   */
  callerGaii?: string;
  /**
   * Who wrote extension code this registration brings in, stamped as the record's
   * installedByPrincipal as every other code write stamps it: an agent or app that installed or
   * migrated without the owner's authority. Absent when the owner's authority did it (in person, or
   * the owner's approval of a request), and the record then counts as the owner's own code, as before
   * (secaudit2026oct26).
   */
  codeWriter?: string;
  /** Who installs, for the schema lock rule on a cortex's schema parts; absent: the owner in person. */
  lockCaller?: SchemaLockCaller;
  /** The session that installs, for what may leave the bin to make room for a skill (services/quota/room.ts). */
  writer?: RoomWriter;
  /**
   * The locks of the cortex this replaces that stay node-wide (services/schema-lock/place.ts
   * operatorNodeWideLocks), read before that cortex was deleted. On a dry run it is still there, and the
   * registration reads them itself.
   */
  nodeWideLocks?: ReadonlySet<string>;
  /**
   * The cortex this replaces, read before it was deleted: one whose parts take its visibility keeps
   * both, and one whose parts are public keeps them public whatever cortex.private_parts says now
   * (services/cortex/parts.ts). Absent on an install.
   */
  replacedCortex?: Pick<CortexExtensionRecord, 'visibility' | 'partsFollowVisibility' | 'status'>;
  /** What the owner set on the part this replaces, for the new version to keep (internal/replaced-part.ts). */
  replacedPart?: ReplacedPart;
  /**
   * A part of this type was stored under `registeredAs` and this same update deleted it, so the
   * registration adds nothing and asks no limit on how many the account or the node holds. A dry run
   * leaves it out: the part is still there and is found by its name.
   */
  replaces?: boolean;
  /**
   * URL rewrites applied to app HTML content at install time. Built by the
   * installer from already-registered cortex/extension components in the same
   * package. Without this, app HTML containing
   *   loadScript('/v1/cortex/comicland-v2/libs/comicland-v2.js')
   * would 404 once the cortex is registered as
   *   comicland-v2-alice-06c4c5af-cortex-comicland-v2
   * (the package-install scheme).
   */
  urlRewrites?: {
    /** Map<originalShortName, registeredAs> for cortex components. */
    cortexNames?: Map<string, string>;
    /** Map<originalShortName, registeredAs> for extension components. */
    extensionNames?: Map<string, string>;
  };
  /**
   * The config the install gives this component, already checked (services/packages/compose/package-config.ts): an
   * app's goes into its config record, an extension's into its own config with secrets encrypted.
   */
  configValues?: Record<string, unknown>;
  /** An extension's config before an update replaced it, so the owner's values and secrets carry over. */
  previousConfig?: Record<string, unknown>;
  odpsFrom?: { stored?: boolean; replaced?: ExtensionRecord | null }; // the content is a stored package's own; the extension it replaces (exchange/odps-write.ts)
  /** The install a skill component belongs to, and each app component's name in it (package-skill-component.ts). */
  packageContext?: { groupId: string; instanceId: string; appNames: Map<string, string> };
  /** The installing account as it was when the install or the update started; absent: read here. */
  accounts?: AccountsNow;
}

// ── Hash utility ─────────────────────────────────────────────────────

/** Compute SHA-256 hash of content string */
export function computeHash(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

// ── Register component ───────────────────────────────────────────────

/** Register a single component in its native storage repository */
export async function registerComponent(
  storage: Storage,
  input: ComponentRegistrationInput,
): Promise<ComponentRegistrationResult> {
  const { config, componentId, type, registeredAs, content, label, owner, ownerGaii, packageName } = input;
  const accounts = input.accounts ?? await accountsNow(storage, owner);
  const now = new Date().toISOString();
  const off = componentTypeOff(config, [type]);
  if (off) return { success: false, componentId, registeredAs, error: `${off.code}: ${off.message}`, refusal: off };
  let originalShortName: string | undefined; // Set by the cortex and extension cases, for the installer's map of the names apps use.
  // A moderator's decision against the name: its code is stored and stays switched off (moderation/install-hold.ts).
  const heldByDecision = type === 'extension' || type === 'cortex' ? await partHeld(storage, config, type, registeredAs) : null;

  try {
    switch (type) {
      case 'csm': {
        let definition: Record<string, unknown>;
        try {
          definition = YAML.parse(content) as Record<string, unknown>;
        } catch (err) {
          logger.warn('component-registrar: suppressed failure, continuing', { error: String(err) });
          // Content might be JSON
          try { definition = JSON.parse(content) as Record<string, unknown>; }
          // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
          catch { definition = { raw: content }; }
        }
        const serviceObj = definition.service as Record<string, unknown> | undefined;
        const serviceType = (serviceObj?.type as string) ?? 'other';
        if (input.dryRun) break;
        // csm.default_visibility, as POST /v1/csm without one, or what the replaced CSM had; the name has the installer's prefix (registeredNameFor).
        await accounts.write(() => storage.createCsm({
          name: registeredAs,
          definition,
          jsonSchemaKey: `csm.${registeredAs}`,
          serviceType,
          registeredBy: owner,
          registeredAt: now,
          updatedAt: now,
          visibility: input.replacedPart?.csm?.visibility ?? csmVisibilityDefault(config),
        }));
        break;
      }

      case 'extension': {
        // Content: JSON { manifest: "YAML", scripts: { "name": "code" } } or raw string
        const parsed = extensionPartsOf(content);
        if (parsed.sharedProblem) return { success: false, componentId, registeredAs, error: `INVALID_INPUT: ${parsed.sharedProblem}` };

        // ONE builder, the same one POST /v1/extensions uses. This branch used to parse the manifest
        // itself and write `config: meta.config` straight through — a second, lenient implementation
        // of install that applied none of the gates the first one has. That mattered because the
        // content does not always come from a published package: routes/instances/migration.ts takes
        // it from the request body under `custom` and `replace`, so an ordinary owner could register
        // an extension with a config of their choosing, active, past everything the front door
        // checks. Whatever the manifest builder refuses, this refuses.
        //
        // installerIsOperator is false here on purpose. A package's extension component has no
        // business granting itself emailPolicy, and none of the seeded packages tries to.
        const built = buildExtensionRecordFromManifest(
          parsed.manifest ?? '', parsed.scripts ?? {}, await limitsFor({ storage, config }, `${owner}@${config.nodeId}`), owner, now, false,
        );
        if (!built.ok) {
          return { success: false, componentId, registeredAs, error: `${built.code}: ${built.message}` };
        }
        originalShortName = built.record.name;

        // The record is stored under the package's generated name, not the manifest's own, and the
        // stored name IS the memory address (`ext:{name}` / `ext:{name}.{instanceId}`). The builder
        // validated metadata.name; this is the one that ends up in the namespace, so it is checked
        // with the same pattern rather than trusted for being generated.
        if (!EXT_NAME_PATTERN.test(registeredAs)) {
          return {
            success: false, componentId, registeredAs,
            error: `INVALID_NAME: "${registeredAs}" is not a valid extension name (lowercase letters, `
              + 'digits and hyphens, 3 to 128 characters). The name becomes this extension\'s memory address.',
          };
        }

        const odps = odpsWriteRefusal(extensionOdpsKey(registeredAs), built.record, input.odpsFrom?.replaced ?? null, { restoring: input.odpsFrom?.stored });
        if (odps) return { success: false, componentId, registeredAs, error: `${odps.code}: ${odps.message}` };

        // The node-wide and per-owner extension ceilings a direct install asks (quota/install-quotas.ts),
        // before the first write and on a dry run. Only a new name counts, as at the direct install:
        // a migration's replacement of the owner's own component adds nothing. A package install
        // created extensions past both ceilings, and the node's ceiling then refused every other
        // account's ordinary install (security review portion 29, F-3a2878c7f4).
        if (!input.replaces && !(await storage.getExtension(registeredAs))) {
          // The real run reserves the name it writes, so two installs at the last place cannot both
          // take it (quota/install-quotas.ts, F-5b86eef8f8); a dry run reserves nothing.
          const overQuota = await extensionInstallRefusal({ storage, config }, owner, (input.lockCaller ?? ownerLockCaller(owner, ownerGaii)).isOperator,
            input.dryRun ? {} : { reserve: registeredAs });
          if (overQuota) return ceilingRefused(componentId, registeredAs, overQuota);
        }

        if (input.dryRun) break;
        // Given config and, on an update, the owner's previous config; secrets encrypted and bound to
        // the stored name (package-config.ts). Always through the merge: without config values the
        // built record went to storage as it was, a manifest's secret default in the clear.
        const extConfig = mergeExtensionConfig(registeredAs, built.record.config ?? {}, input.configValues, input.previousConfig, config, { owner, appNames: input.packageContext?.appNames });
        if (extConfig === null) {
          await releaseInstallReservation(storage, 'extension', registeredAs);
          return { success: false, componentId, registeredAs, error: 'ENCRYPTION_NOT_CONFIGURED: a secret config value needs AIMEAT_ENCRYPTION_KEY on this node' };
        }
        // The install role applies here as on every /v1/extensions door: an account that may not install
        // extension code gets it switched off, waiting for an operator (extension-code-hold.ts; round 8c).
        const roleHeld = (await installRoleRefusal(storage, config, owner)) !== null;
        const was = input.replacedPart?.extension;
        const ownerOff = switchedOff(was);
        const created = await accounts.write(() => storage.createExtension({
          ...built.record,
          config: roleHeld ? { ...extConfig, [EXTENSION_CODE_HOLD_KEY]: 'pending' } : extConfig,
          name: registeredAs,
          description: built.record.description || label,
          // A package component is live as soon as its package is installed; there is no separate
          // activate step in that flow. An update leaves one its owner switched off as it is.
          status: roleHeld || heldByDecision || ownerOff ? 'inactive' : 'active',
          ...(ownerOff ? { activatedAt: was?.activatedAt } : roleHeld || heldByDecision ? {} : { activatedAt: new Date().toISOString() }),
          ...(was?.unattendedReadAuthority ? { unattendedReadAuthority: was.unattendedReadAuthority } : {}),
          ...(input.codeWriter ? { installedByPrincipal: input.codeWriter } : {}),
        }));
        await aggregateExtensionNow(config, storage, registeredAs); // its tools answer when the install does
        if (roleHeld) {
          const requestId = await askOperatorsForExtensionCode({ storage, config }, created, requesterFromPrincipal(input.callerGaii ?? ownerGaii), packageName);
          return { success: true, componentId, registeredAs, originalShortName, awaitingOperator: { extension: registeredAs, request_id: requestId } };
        }
        break;
      }

      case 'cortex': {
        // Content: JSON { manifest: "YAML", libs: { "file.js": "code" } } or raw string. The standard
        // manifest lists its components under `spec`; the flat form the bundled packages use lists
        // them at the top, and is read when `spec` has none (package-component-collisions.ts).
        const { manifestStr, meta, libs, components: componentsRaw } = cortexComponentsOf(content);

        const metadata = (meta.metadata ?? meta) as Record<string, unknown>;
        originalShortName = (metadata.name as string) || undefined;

        // Each component keeps what its author wrote (a schema's JSON Schema, a prompt's variables),
        // with `content` kept as the string it has always been stored as.
        const cortexComponents: Record<string, unknown>[] = componentsRaw.map(c => ({
          ...c,
          type: (c.type as string) ?? 'lib',
          name: (c.name as string) ?? '',
          content: typeof c.content === 'string' ? c.content : JSON.stringify(c.content ?? ''),
        }));
        // What this registration writes, recorded as an activation records it, so the uninstall and
        // every teardown find it (services/cortex/lifecycle.ts removeCortex).
        const artifacts: CortexActivationArtifacts = {
          schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: Object.keys(libs),
        };

        // A schema part may not replace another principal's node-wide lock: it governs every owner on the
        // node, and the uninstall deletes what the activation recorded. Asked before the first write.
        const lockRefusal = await componentCollision(storage, {
          type, content, registeredAs, componentId, owner, ownerGaii, groupId: input.packageContext?.groupId,
        });
        if (lockRefusal) return { success: false, componentId, registeredAs, error: lockRefusal.error };
        // And the lock rule the schema route and the activation ask (package-schema-lock.ts).
        const lockCaller = input.lockCaller ?? ownerLockCaller(owner, ownerGaii);
        const ruled = await cortexLockRuleRefusal({ storage, config: input.config }, lockCaller, content, componentId);
        if (ruled) return { success: false, componentId, registeredAs, error: ruled.error };
        const replaced = input.dryRun ? await storage.getCortexExtension(registeredAs) : null;
        const leaves = replaced ? schemaLocksOf(replaced) : [];
        const stays = input.nodeWideLocks ?? await operatorNodeWideLocks(storage, input.config.nodeId, owner, leaves);
        const noRoom = (q: { status: number; code: string; message: string }): ComponentRegistrationResult =>
          ({ success: false, componentId, registeredAs, error: `${q.code}: ${q.message}`, refusal: { status: q.status, code: q.code, message: q.message } });
        const overLimit = await packageLockLimitRefusal({ storage, config: input.config }, lockCaller, [content], leaves, stays);
        if (overLimit) return noRoom(overLimit);
        // The node's own shelf of libraries is the operator's to fill (services/cortex-record/library.ts). This
        // registration stores the manifest as installCortex does, so it asks the same question of the
        // same caller, before the first write and on a dry run: a package part whose manifest says
        // `spec.shelf: node` is refused to anyone but the operator in person or the operator's agent
        // holding operator:admin. Without it an agent refused by POST /v1/cortex put the same manifest
        // on the shelf by installing it as a package (change-prover run of 2026-12-19).
        const shelf = shelfRefusal(manifestStr, lockCaller.isOperator);
        if (shelf) return { success: false, componentId, registeredAs, error: `${shelf.code}: ${shelf.message}` };
        // The node-wide and per-owner cortex ceilings a direct install asks (quota/install-quotas.ts), for a
        // new name only (security review portion 29, F-3a2878c7f4).
        const cortexQuota = await cortexInstallRefusal({ storage, config }, !input.replaces && !(await storage.getCortexExtension(registeredAs)),
          { owner, isOperator: lockCaller.isOperator }, input.dryRun ? {} : { reserve: registeredAs });
        if (cortexQuota) return ceilingRefused(componentId, registeredAs, cortexQuota);

        if (input.dryRun) break;
        // For whom the prompts are written: everybody, or by the cortex's visibility (cortex/parts.ts).
        const previous = input.replacedCortex;
        const marked = !!(previous ?? newCortexMark(input.config)).partsFollowVisibility;
        const visibility = previous?.visibility ?? 'private';
        const off = !!heldByDecision || previous?.status === 'inactive'; // an update leaves one its owner switched off as it is
        const place = partsPlace({ installedBy: owner, visibility, partsFollowVisibility: marked },
          { gaii: ownerGaii, identity: ownerGaii }, input.config.nodeId);
        if (place.level === 'owner') artifacts.partsHolders = [place.owner];
        await accounts.write(() => storage.createCortexExtension({
          name: registeredAs,
          namespace: owner,
          shortName: (metadata.name as string) ?? label,
          apiVersion: (metadata.api_version as string) ?? 'v1',
          version: (metadata.version as string) ?? '1.0.0',
          description: (metadata.description as string) ?? label,
          author: (metadata.author as string) ?? owner,
          tags: (metadata.tags as string[]) ?? [],
          labels: {},
          status: off ? 'inactive' : 'active',
          visibility,
          ...(marked ? { partsFollowVisibility: true } : {}),
          ...(off ? {} : { activatedAt: now }),
          installedAt: now,
          installedBy: owner,
          manifest: manifestStr,
          components: cortexComponents as unknown as CortexComponent[],
          activationArtifacts: { ...artifacts, libFiles: [...artifacts.libFiles] },
        }));

        // Store lib files — rewrite extension and cortex short-name
        // references so they hit the per-instance registered names. Without
        // this, comicland-v2.js's hardcoded
        //   session.fetch('/v1/ext/comicland-v2/users', ...)
        //   AIMEAT.data.getPublic('ext:comicland-v2', 'config.app')
        // would 404 once the extension is registered as
        //   comicland-v2-alice-cade9406-extension-comicland-v2.
        for (const [libName, libContent] of Object.entries(libs)) {
          const rewrittenLib = rewriteComponentRefs(
            libContent,
            input.urlRewrites?.cortexNames,
            input.urlRewrites?.extensionNames,
          );
          await accounts.write(() => storage.setCortexLibFile(registeredAs, libName, rewrittenLib));
        }

        // Switched off, by a decision or its owner: its locks and prompts are written when it is activated (cortex/lifecycle.ts).
        if (off) break;

        // Auto-activate: process components that need native registration. The structure locks first, all
        // of them or none.
        const locked = await storeCortexPartLocks(storage, input.config.nodeId, accounts, {
          components: cortexComponents, owner, ownerGaii, isOperator: lockCaller.isOperator, stays, now, room: lockRoom(input.config, 'library'),
        }).catch((err: unknown) => { if (err instanceof AccountGoneError || err instanceof SchemaLockLimitError) return err; throw err; });
        if (!locked || locked instanceof Error) {
          // Another request took the account's last places since the question above, or the account was
          // erased meanwhile: this part goes too.
          await deleteComponent(storage, 'cortex', registeredAs, ownerGaii);
          return noRoom(locked ?? accountLockLimit(await accountLockMax(storage, input.config.nodeId, owner)));
        }
        artifacts.schemaKeys.push(...locked);
        if (locked.length > 0) await storage.updateCortexExtension(registeredAs, { activationArtifacts: artifacts });
        artifacts.promptKeys.push(...await storePackagePrompts(storage, registeredAs, cortexComponents, place, now));
        if (artifacts.promptKeys.length > 0) {
          // As an activation notes it, so a prompt its account wrote since is seen (cortex/parts.ts).
          if (place.level === 'owner') artifacts.partsWrittenAt = Object.fromEntries(artifacts.promptKeys.map(key => [writtenKey(place.owner, key), now]));
          await storage.updateCortexExtension(registeredAs, { activationArtifacts: artifacts });
        }
        break;
      }

      case 'app': {
        // Rewrite hardcoded cortex/extension references in the app HTML
        // (loadScript URLs, fetch URLs, AND ext:<name> memory namespaces) so
        // they point at the per-instance registered component names.
        const rewritten = rewriteComponentRefs(
          content,
          input.urlRewrites?.cortexNames,
          input.urlRewrites?.extensionNames,
        );
        // BUNDLED CREWS TRAVEL WITH THE APP. Read AFTER the rewrite, so an `ext:<name>` a crew-def
        // names in its own prompts points at this instance's extension rather than the author's.
        // Validated with the same function the publish route uses, and refused the same way: a
        // non-conforming crew-def must not reach a fleet through the package door either, and
        // refusing here hands the installer its existing reverse rollback instead of installing an
        // app whose agents are quietly absent. → app-bundled-crews.ts
        const bundledCrews = parseBundledCrews(rewritten);
        let cortex: { agents: Record<string, unknown>[] } | undefined;
        if (bundledCrews) {
          const checked = validateCortexAgents(bundledCrews);
          if (!checked.ok) {
            return {
              success: false, componentId, registeredAs,
              error: `app declares crew-defs that are not valid: ${checked.errors.join('; ')}`,
            };
          }
          cortex = { agents: checked.agents as unknown as Record<string, unknown>[] };
        }

        // THROUGH THE SAME DOOR AS AN ORDINARY PUBLISH. This used to call storage.createApp with a
        // synthesised manifest, which meant a package-installed app skipped the artifact lint, the
        // AI-posture lint, the data-map stamp, the provenance mint, its own address and the
        // dependency map — a second implementation of publishing, and the reason registeredNameFor
        // had to grow a `.html` workaround. publishApp does all of it, and returns a refusal rather
        // than throwing, so the installer's existing reverse rollback handles a bad component.
        //
        // The rewrite and the crew parse stay ABOVE, in that order: the rewrite has to happen before
        // the crews are read, so an `ext:<name>` inside a crew prompt points at this instance's copy.
        const app = (input.meta?.app ?? {}) as Record<string, unknown>;
        // The dry run goes THROUGH publishApp rather than around it: the artifact lint, the
        // per-owner quota and the delegated-settings check are its refusals, and a second reading of
        // them here would be the drift this file's own comment above already names.
        const published = await publishApp(storage, input.config, {
            ...(input.dryRun ? { dryRun: true as const } : {}), accounts,
          ...(input.replaces ? { enforceQuota: false } : {}), replaced: input.replacedPart?.app, // the update deleted this app a moment ago
          ownerName: owner,
          ownerGhii: ownerGaii,
          callerGaii: input.callerGaii ?? ownerGaii,
          publishGate: null, // the install is the owner's act (install requests); the app keeps the new-app defaults, an update what it had
          filename: registeredAs,
          data: Buffer.from(rewritten, 'utf-8'),
          mimeType: 'text/html',
          requested: {
            // The component's own metadata first; the package-level values are the fallback, which
            // is what every package written before `meta` existed still gets.
            name: (app.name as string) || label,
            description: (app.description as string)
              || (input.packageDescription ? `${label} -- ${input.packageDescription}` : `Installed from package: ${packageName}`),
            descriptions: app.descriptions as Record<string, string> | undefined,
            version: (app.version as string) || '1.0.0',
            category: (app.category as string) || input.packageCategory || 'utility',
            tags: [...((app.tags as string[]) ?? input.packageTags ?? []), 'package-installed'],
            icon: app.icon as string | undefined,
            // The rewritten source is what the dependency map reads; a stale declared list from the
            // author's node would name cortexes under names this instance does not use.
            usesCortex: [],
            ...(cortex ? { cortexAgents: cortex.agents } : {}),
          },
          accessCode: { mode: 'carry' },
          source: 'package-install',
        });

        if ('refusal' in published) {
          return {
            success: false,
            componentId,
            registeredAs,
            // Verbatim, so a quota ceiling or a broken artifact says which it was instead of
            // "component failed".
            error: `${published.refusal.code}: ${published.refusal.message}`,
          };
        }

        // THE MAP THE AUTHOR WROTE, UNDER THE NAME THIS NODE GAVE THE APP. publishApp above stamped
        // the manifest from whatever map exists here, which for a fresh install is none — so a
        // packaged app arrived saying nothing about where it puts its data, however carefully its
        // author had written that down. The document travels in `meta.app.datamap`; the stamp never
        // could, because it addresses `apps.<id>.datamap` and the id is this instance's, not theirs.
        //
        // AFTER the publish, not before: a refused publish must not leave a map behind for an app
        // that does not exist, and the installer's reverse rollback removes the app rather than the
        // records beside it.
        //
        // Never fails the component. A map is a statement about storage, not a property of the
        // bytes, and the app itself installed fine — the same reason publishApp warns rather than
        // refuses over one. It is logged, so an operator can see which map did not land.
        if (!input.dryRun && app.datamap && typeof app.datamap === 'object') {
          const put = await putProgramMap(
            storage, input.config,
            { principal: input.callerGaii ?? ownerGaii, ownerName: owner, roles: ['owner'], scopes: [] },
            ownerGaii, registeredAs, app.datamap as Record<string, unknown>, now,
          );
          if ('refusal' in put) {
            logger.warn('component-registrar: the package app\'s data map was not stored', {
              app: registeredAs, code: put.refusal.code, message: put.refusal.message,
            });
          }
        }
        // The app's tool list, without prices, under this app's own name (package-app-tools.ts).
        if (!input.dryRun) await installPackageAppTools(storage, { ownerGhii: ownerGaii, filename: registeredAs, tools: app.tools, extensionNames: input.urlRewrites?.extensionNames, now });
        // The config the install was given, checked before anything registered (package-config.ts).
        if (!input.dryRun && input.configValues && Object.keys(input.configValues).length) {
          await writeAppConfigValues(storage, ownerGaii, registeredAs, input.configValues as AppConfigValues);
        }
        break;
      }

      case 'msm': {
        let definition: Record<string, unknown>;
        try { definition = YAML.parse(content) as Record<string, unknown>; }
        catch (err) {
          logger.warn('component-registrar: suppressed failure, continuing', { error: String(err) });
          try { definition = JSON.parse(content) as Record<string, unknown>; }
          // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
          catch { definition = { raw: content }; }
        }
        const auth = definition.auth as Record<string, unknown> | undefined;
        const actionsArr = (definition.actions ?? []) as unknown[];
        if (input.dryRun) break;
        await accounts.write(() => storage.createMsm({
          name: registeredAs,
          definition,
          category: (definition.category as string) ?? 'utility',
          authType: (auth?.type as string) ?? 'none',
          actionsCount: actionsArr.length,
          registeredBy: owner,
          registeredAt: now,
          updatedAt: now,
        }));
        break;
      }

      case 'memory': {
        // Content: JSON { entries: [{ key, value, visibility?, tags? }] } or simple object; the
        // author's keys are used as-is (package-memory-component.ts reads them).
        const entries = memoryComponentEntries(content, registeredAs);
        // The keys land in the INSTALLER's namespace, and a package is somebody else's content: none
        // may be a key the node reads and trusts, nor one in the skill registry or an organism's
        // namespace (package-memory-component.ts). Checked before the first write, dry run included.
        const reserved = reservedKeysInComponent(type, content, registeredAs);
        if (reserved.length > 0) {
          return { success: false, componentId, registeredAs, error: `RESERVED_KEY: ${reservedComponentMessage(componentId, reserved)}` };
        }
        // Nor a key the owner already has, unless this component or another install of the same
        // package wrote it (package-component-collisions.ts). Asked before the first write.
        const groupId = input.packageContext?.groupId;
        const taken = await componentCollision(storage, { type, content, registeredAs, componentId, owner, ownerGaii, groupId });
        if (taken) return { success: false, componentId, registeredAs, error: taken.error };
        if (input.dryRun) break;
        const storedKeys: string[] = [];
        for (const entry of entries) {
          // Use entry key as-is — the package author controls the final memory key names
          const memKey = entry.key;
          storedKeys.push(memKey);
          await storage.setMemory({
            key: memKey,
            ownerGaii,
            value: entry.value,
            ...recordLevel(input.replacedPart?.closedRecords?.get(memKey), (entry.visibility as 'private' | 'owner' | 'public') ?? 'private'),
            // The package's tag marks the record as this package's, so another install of it may
            // rewrite it and nothing else may (package-component-collisions.ts).
            tags: [...(entry.tags ?? ['package-installed']), ...(groupId ? [packageTag(groupId)] : [])],
            ttlHours: null,
            version: 1,
            createdAt: now,
            updatedAt: now,
          });
        }
        // Store a manifest key so delete/fetch can find these entries later
        await storage.setMemory({
          key: `_pkg:${registeredAs}`,
          ownerGaii,
          value: storedKeys,
          visibility: 'private',
          tags: ['package-manifest'],
          ttlHours: null,
          version: 1,
          createdAt: now,
          updatedAt: now,
        });
        break;
      }

      case 'translation': {
        // Nothing to validate beyond the parse below, and the writes are keyed puts that cannot
        // clash: a dry run for these two is a yes.
        if (input.dryRun) break;
        // Content: JSON { "en": { ... }, "fi": { ... } }
        const memKey = `i18n.${registeredAs}`;
        let value: unknown;
        try { value = JSON.parse(content); }
        // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
        catch { value = { raw: content }; }
        await storage.setMemory({
          key: memKey,
          ownerGaii,
          value,
          ...recordLevel(input.replacedPart?.closedRecords?.get(memKey), 'public'),
          tags: ['translation', 'package-installed'],
          ttlHours: null,
          version: 1,
          createdAt: now,
          updatedAt: now,
        });
        break;
      }

      case 'skill': {
        // Published in the owner's registry, bound to this install's copy of its app; the owner's own
        // skill of the same name is never overwritten (package-skill-component.ts).
        const out = await registerSkillComponent(storage, {
          config, owner, ownerGaii, publisher: input.callerGaii ?? ownerGaii, writer: input.writer, content, meta: input.meta,
          packageContext: input.packageContext, dryRun: input.dryRun,
        });
        if (!out.ok) return { success: false, componentId, registeredAs, error: out.error };
        if (out.skipped) return { success: true, componentId, registeredAs, skipped: out.skipped };
        break;
      }

      case 'function': {
        // An AI function made in the installer's own account; the installer's own function of the
        // same name is never replaced (package-function-component.ts).
        const out = await registerFunctionComponent(storage, {
          config, ownerGaii, content, accounts, ...(input.packageContext ? { packageContext: input.packageContext } : {}), ...(input.dryRun ? { dryRun: true } : {}),
        });
        if (!out.ok) return { success: false, componentId, registeredAs, error: out.error };
        if (out.skipped) return { success: true, componentId, registeredAs, skipped: out.skipped };
        break;
      }

      default:
        return { success: false, componentId, registeredAs, error: `Unknown component type: ${type}` };
    }

    return { success: true, componentId, registeredAs, originalShortName, ...(heldByDecision ? { heldByDecision } : {}) };
  } catch (err) {
    // A write that failed after the ceiling reserved its name frees the place at once.
    if (!input.dryRun && (type === 'extension' || type === 'cortex')) {
      await releaseInstallReservation(storage, type, registeredAs).catch(e => logger.warn('component-registrar: the install reservation could not be freed', { name: registeredAs, error: String(e) }));
    }
    return {
      success: false, componentId, registeredAs, error: err instanceof Error ? err.message : String(err),
      ...(err instanceof AccountGoneError ? { refusal: { status: err.status, code: err.code, message: err.message } } : {}),
    };
  }
}

// ── Delete component ─────────────────────────────────────────────────

/**
 * Delete a previously registered component from its native storage. A skill is deleted only with
 * `pkg`, and only when that package install published it: the name may be the owner's own skill.
 * `pkg.mayRemove` is asked about each record of a memory component; without it every record goes.
 */
export async function deleteComponent(
  storage: Storage,
  type: PackageComponentType,
  registeredAs: string,
  ownerGaii: string,
  pkg?: { config: AimeatConfig; groupId: string; instanceId: string; mayRemove?: MayRemove },
): Promise<boolean> {
  try {
    switch (type) {
      case 'csm':
        return await storage.deleteCsm(registeredAs);
      case 'extension': {
        // A bare name is written down with its holder, as uninstallExtension and removeCortex do, so
        // the next account's install of the name goes to `<installer>/<name>` and never reaches what
        // the apps and the ext:<name> memory of this one named (secaudit2026oct26).
        const installed = await storage.getExtension(registeredAs);
        const holder = installed?.installedBy;
        // An AI provider's key stays with the hosts of the manifest it was given for, as uninstallExtension keeps it.
        const nodeId = pkg?.config.nodeId ?? currentNodeId();
        if (nodeId) await bindExtensionProviderKeys(storage, nodeId, installed ?? null);
        const deleted = await storage.deleteExtension(registeredAs);
        if (deleted && holder) await releaseName(storage, 'extension', registeredAs, holder, installed?.nameSince);
        // A rolled-back install frees the place its name reserved (quota/install-quotas.ts).
        await releaseInstallReservation(storage, 'extension', registeredAs);
        return deleted;
      }
      case 'cortex': {
        // The one uninstall of a cortex (services/cortex/lifecycle.ts removeCortex): an active one is
        // taken down first, so the actions, boards, schema locks and prompts its activation made go
        // before the record does. The calling endpoint has checked that the caller owns the package;
        // the actor is that owner, under the account name and the GHII the package code paths pass here.
        const ctx = await storage.getCortexExtension(registeredAs);
        // removeCortex frees the place the install reserved; with no record, it is freed here.
        if (!ctx) {
          await releaseInstallReservation(storage, 'cortex', registeredAs);
          return await storage.deleteCortexExtension(registeredAs);
        }
        return await removeCortex(storage, ctx, { gaii: ctx.installedBy, identity: ownerGaii });
      }
      case 'app': {
        // Three things are created for an app now that it goes through publishApp: the rows, the
        // dependency edges and the subdomain. The edges go with the rows; the subdomain row stays,
        // held for this owner. Both are visible in the rollback path, where a half-installed package ends up.
        const ownerName = localAccountName(ownerGaii);
        await forgetDependencies(storage, 'app', appRef(ownerName, registeredAs));

        // The app's own address is held for this owner, not deleted: its visitors' browser data lives
        // on that origin (services/subdomain/held-app-labels.ts; secaudit2026oct22).
        await holdAppLabels(storage, ownerName, registeredAs, pkg?.config);
        return await storage.deleteApp(ownerGaii, registeredAs);
      }
      case 'msm':
        return await storage.deleteMsm(registeredAs);
      case 'memory': {
        await deleteMemoryPart(storage, ownerGaii, registeredAs, pkg?.mayRemove);
        return true;
      }
      case 'translation':
        return await storage.deleteMemory(ownerGaii, `i18n.${registeredAs}`);
      case 'skill':
        return pkg ? await deleteSkillComponent(storage, pkg.config, registeredAs, ownerGaii, pkg) : false;
      case 'function':
        return pkg ? await deleteFunctionComponent(storage, pkg.config, registeredAs, ownerGaii, pkg) : false;
      default:
        return false;
    }
  } catch (err) {
    logger.warn('component-registrar: suppressed failure, continuing', { error: String(err) });
    return false;
  }
}

// ── Fetch component content ── moved to component-content.ts (max-file-lines), re-exported here
export { fetchComponentContent } from './content.js';
