/**
 * @file src/routes/extensions/crud.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Extension lifecycle REST routes — list, install (POST), idempotent upsert (PUT),
 *   inspect, action-script get/patch, uninstall (DELETE), activate/deactivate. Extracted from
 *   src/routes/extensions.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-29 — PUT and the script PATCH judge the email grant by the record the write replaced
 *     (config-write.ts replaceExtensionConfig); an operator's PATCH that removed one says so in `warnings`.
 *   2026-12-29 — PATCH of an action script and PUT move a question about the email grant that still
 *     waits to the new code (services/extension/email-policy-ask.ts emailGrantAfterWrite).
 *   2026-12-29 — PUT over an extension that held the operator's email grant asks the operators also when
 *     the new manifest does not name emailPolicy, and an operator's own PUT that removes the grant
 *     answers a warning (services/extension/email-policy-ask.ts emailGrantAfterWrite).
 *   2026-12-27 — A manifest's schedules are held to the installing account's own limit (consumer accounts phase 6).
 *   2026-12-27 — A closed account's extension is not listed and answers as a missing one (services/extension/withheld.ts; consumer accounts phase 5).
 *   2026-12-27 — An operator's switch-off or delete of somebody's extension is kept as a decision, and the switch-on asks it (consumer accounts phase 5).
 *   2026-12-26 — GET /v1/extensions lists an extension that was never activated only to the account that
 *     installed it and to an operator (services/extension/listed-to.ts).
 *   2026-12-26 — GET :name shows the config values an owner set only to that account and the operator
 *     (services/extension/config-shown.ts).
 *   2026-12-26 — `used_by` names the apps the app list shows the reader and the cortexes they may see;
 *     the counts stay over everyone (security review portion 63, CB1, F-70907eeaff).
 *   2026-12-26 — GET :name takes `source`, `script` and `offset`: the source inside one tool answer,
 *     and one script of it in parts (services/extension/source-answer.ts).
 *   2026-12-26 — Every answer adds `stored_name`, the key the extension is kept under (component-address/address.ts).
 *   2026-12-25 — POST and PUT under a plain name another account holds store the extension as
 *     `<owner>/<name>` in place of 409 and 403, and `warnings` says so (component-address/address.ts). A plain
 *     name in the detail read that means nothing to the caller is tried as the calling app's.
 *   2026-12-26 — The list and the detail answer person_data: what the extension declares it does with the
 *     data of the person it runs for, or null (services/extension/person-data-declaration.ts).
 *   2026-12-21 — The action PATCH refuses a version past EXT_VERSION_MAX_LENGTH (256) characters as it
 *     refuses one that cannot be pinned, and the answer quotes at most 64 of them (security review
 *     portion 29, F-9bccd9df15).
 *   2026-12-17 — GET /v1/extensions reads the extensions lean (no action scripts), since the answer
 *     names none; it parsed every script of every extension on each request, signed in or not
 *     (security review portion 27, F-fdfde3c3bf). The install asks the one install rule
 *     (hasExtWritePermission → canManageExtensionAs), which refuses a visitor from another node.
 *   2026-12-18 — The script PATCH writes with newCode, so an operator's email grant written while it
 *     ran stays with the reviewed code (change proof, portion 26).
 *   2026-12-17 — PATCH .../actions/:actionId/script writes through writeExtensionConfig, on the config's
 *     version: a node mark written since the record was read is kept (coherence review remark 5). It also
 *     refuses with CODE_TOO_LARGE a script that leaves the actions past the stored-code ceiling
 *     (services/extension-record/manifest-bounds.ts storedCodeRefusal), as every install path does.
 *   2026-12-10 — The list and the detail answer shared_vault_secrets: the installer's own secrets the
 *     extension uses for every caller, by name (services/extension/shared-vault-secrets.ts).
 *   2026-12-01 — PUT /v1/extensions/:name answers config_kept and config_dropped: the owner's own
 *     config values the update kept (services/extension/owner-config.ts).
 *   2026-11-21 — GET /v1/extensions/:name?full=true also answers `manifest` (YAML) and `scripts`, which
 *     install the extension again as it is (services/extension/manifest-export.ts).
 *   2026-10-29 — Activate answers 409 AWAITING_OPERATOR for an extension whose code a package brought in
 *     under install role operator, until an operator allows it; an operator's activate is that approval
 *     (services/extension-code-hold.ts; secaudit2026oct26 round 8c).
 *   2026-10-26 — The owner is additive: an install keeps its bare name, PUT and POST meet another
 *     account's record as before, and every answer keeps `name` and adds `owner` and `full_name`
 *     (Jouni, 2026-10-26; services/component-address.ts).
 *   2026-10-25 — Names live in the owner's namespace (services/component-address.ts): an install is
 *     stored as `<owner>/<name>` (or the owner's existing or released bare name); `:name` takes
 *     `<owner>/<name>` encoded as one segment, the alias of a bare record, or a bare name (the detail
 *     and versions read the bare record first, the managing routes the caller's own); PUT creates only in the caller's own namespace (owner namespaces wish,
 *     secaudit2026oct22).
 *   2026-10-25 — An install, redeploy or script change the install role refuses says so, naming the
 *     setting and the operator (installRoleRefusal; secaudit2026oct22 lead 128).
 *   2026-10-25 — GET :name answers installedByPrincipal again, the same writer GET :name/versions
 *     names: who wrote the code, including which agent, is public provenance (Jouni, 2026-10-25,
 *     secaudit2026oct22 lead 98). This undoes the v1.10.0 hiding.
 *   2026-10-26 — PATCH of an action script stamps installedByPrincipal with the resolved identity
 *     (code scanning 1765); an agent's GAII is unchanged, an owner session writes its GHII.
 *   2026-10-25 — emailPolicy 'unrestricted' is asked of the operators instead of dropped: a script
 *     PATCH by a caller that is not an operator caller holds the grant back from the new code and
 *     files the question, and POST and PUT with a manifest asking for it file the question too; each
 *     answers `approval_request` (secaudit2026oct22; Jouni, 2026-10-25).
 *   2026-10-25 — GET :name/versions answers created_by to every caller again: who wrote a version is
 *     public provenance (Jouni, 2026-10-25, transparency).
 *   2026-10-25 — PUT on an installed extension asks the manage rule as a code write (writesCode), so the install role still decides it (secaudit2026oct22).
 *   2026-10-25 — PATCH :name/actions/:actionId keeps emailPolicy only for an operator caller, as PUT does (secaudit2026oct22).
 *   2026-10-21 — A changed action script drops the old-code first-use mark (services/extension-first-use-keep.ts).
 *   2026-10-21 — The list and GET /v1/extensions/:name answer `uses_secrets` (services/extension-secret-uses.ts).
 *   2026-10-21 — ?full=true asks isAnonymousPrincipal (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.10.1 — 2026-10-20 — GET /v1/extensions/:name leaves out unattendedReadAuthority too: it is served with its meaning on GET /v1/extensions/:name/unattended-reader (Jouni, 2026-10-20).
 *   v1.10.0 — 2026-10-20 — GET /v1/extensions/:name leaves out installedByPrincipal: the door is optionalAuth, and the field names the owner's agent (secaudit 2026-10, extension-system-run:files-read-as-owner-ghii).
 *   v1.9.1 — 2026-10-05 — POST /v1/extensions drops its unused owner-role variable, so no hand-written owner test is left here (secaudit 2026-10, C4).
 *   v1.9.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/extensions.ts (max-file-lines)
 *   v1.1.0 — 2026-08-10 — GET :name/actions/:actionId checks installedBy, as the PATCH beside it
 *                         always has. It returns scriptContent, and the ext:write scope was the
 *                         only thing in front of it — which an owner session bypasses.
 *   v1.2.0 — 2026-08-11 — The write itself lives in services/extension-lifecycle.ts, which the MCP
 *                         tools now call too. These handlers keep the permission decision, the
 *                         envelope and the wording; the quota, the secret handling, the swap, the
 *                         schedule bookkeeping and the memory cleanup are one implementation.
 *   v1.3.0 — 2026-09-03 — GET /v1/extensions is optionalAuth and carries installedBy, used_by and the manifest schedules; the detail carries versions; GET /:name/versions.
 *   v1.4.0 — 2026-09-05 — The list and the detail carry `workspace`, the manifest's `workspace:` declaration (or null).
 *   v1.5.0 — 2026-09-13 — POST and PUT hand back a refused write's details, so an install refused with
 *                         ODPS_FIELD_TOO_LONG (services/extension-lifecycle.ts) names the field, its
 *                         length, the cap and the room left.
 *   v1.6.0 — 2026-09-16 — Install, update, activate and deactivate answer with secret config masked
 *                         (shownExtension), as GET :name does. They returned the ciphertext and the
 *                         __secretKeys marker.
 *   v1.7.0 — 2026-09-24 — PATCH :name/actions/:actionId makes a changed script a new version and
 *                         keeps it (secaudit 2026-09, A6-7): `version` in the body, or the next one not
 *                         kept yet; the answer names it and the previous one. It swapped the script
 *                         under the unchanged version, so a call pinned to that version ran the patch.
 *   v1.8.0 — 2026-09-28 — PATCH :name/actions/:actionId refuses a script change on an extension a
 *                         managed package install owns, 409 MANAGED_BY_PACKAGE (services/managed-install/package-managed.ts).
 */
import { Router, type Request } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { callerOf } from '../../middleware/caller.js';
import { requesterOf } from '../../services/publish-requests/ask.js';
import { emailGrantAfterWrite, grantsUnrestrictedEmail, EMAIL_POLICY_KEY, type EmailGrantAnswer } from '../../services/extension/email-policy-ask.js';
import { requireAuth, requireScope, requireAnyScope, optionalAuth } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { emitChange } from '../../services/event-bus.js';
import type { Scheduler } from '../../services/scheduler.js';
import { logger } from '../../utils/logger.js';
import {
  writeExtensionRecord, activateExtension, deactivateExtension, uninstallExtension, scheduleLimitWarning,
} from '../../services/extension/lifecycle.js';
import { actDone, actGate } from '../../services/moderation/decision.js';
import { carriedConfigAnswer } from '../../services/extension/owner-config.js';
import { shownConfig } from '../../services/extension/config-shown.js';
import { ExtensionInstallSchema, validateBody } from '../../models/schemas.js';
import { getExtSecretKeys, maskSecretFields } from '../../services/extension-record/secrets.js';
import { extensionsListedTo } from '../../services/extension/listed-to.js';
import { usesSecretsOf } from '../../services/extension-record/secret-uses.js';
import { sharedVaultNames } from '../../services/extension/shared-vault-secrets.js';
import { withoutFirstUseKeep } from '../../services/extension/first-use-keep.js';
import { dependencyIndex, usedBySummary } from '../../services/dependency-map.js';
import { namesForReader } from '../../services/cortex/names-for-reader.js';
import {
  listVersions, isPinnableVersion, nextFreeVersion, keptVersionRefusal, versionExistsRefusal, extensionCodeOf,
  snapshotExtensionVersion,
} from '../../services/component-address/versions.js';
import { buildExtensionRecordFromManifest } from '../../services/extension/manifest.js';
import { managedChangeRefusal } from '../../services/managed-install/package-managed.js';
import { hasExtWritePermission, mayManageInstalledExt, extWriteRefusalText, codeWriteRefusalText } from './permissions.js';
import { isOperatorCaller } from '../../services/operator/override.js';
import { codeHoldRefusal, takeHoldOff } from '../../services/extension/code-hold.js';
import { replaceExtensionConfig } from '../../services/extension/config-write.js';
import { storedCodeRefusal, EXT_VERSION_MAX_LENGTH } from '../../services/extension-record/manifest-bounds.js';
import { generateUploadToken, buildUploadMeta } from '../../services/upload/token.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { workspaceDeclarationOf } from '../../services/extension/workspace-declaration.js';
import { personDataOf } from '../../services/extension/person-data-declaration.js';
import { manifestOfRecord, scriptFilesOf } from '../../services/extension/manifest-export.js';
import { extensionScript, extensionSource, noSuchScript } from '../../services/extension/source-answer.js';
import { toolAnswerBudgetChars } from '../../models/answer-budget.js';
import {
  findExtension, extensionToUpdate, placeExtensionInstall, splitComponentAddress, shortNameOf, addressSegment, nameFieldsOf, withOwnerFields,
} from '../../services/component-address/address.js';
import { limitsFor } from '../../services/quota-record/own-limits.js';
import { nameReaderOfRequest } from '../../services/component-address/app-name-context.js';
import { extensionKnownTo } from '../../services/extension/withheld.js';

/**
 * The record as a write door answers with it: secret config fields masked and the __secretKeys
 * marker gone, as GET /v1/extensions/:name has always shown it. The install, update, activate and
 * deactivate doors returned the stored record, ciphertext and marker included.
 */
function shownExtension<T extends { name: string; installedBy?: string; config?: Record<string, unknown> } | null | undefined>(ext: T): T {
  if (!ext) return ext;
  // `name` as the manifest gives it, plus `owner` and `full_name` (services/component-address/address.ts).
  return { ...withOwnerFields(ext), config: maskSecretFields(ext.config, getExtSecretKeys(ext as unknown as Parameters<typeof getExtSecretKeys>[0])) };
}

/** `warnings` of an install's answer: where it was stored when that is not the plain name, then the manifest's own. */
function warningsOf(notice: string | null | undefined, warnings: string[] | undefined): { warnings?: string[] } {
  const all = [...(notice ? [notice] : []), ...(warnings ?? [])];
  return all.length ? { warnings: all } : {};
}

export function registerExtensionCrudRoutes(router: Router, config: AimeatConfig, storage: Storage, scheduler?: Scheduler): void {
  /** What POST and PUT answer about the operator's email grant after the write (services/extension/email-policy-ask.ts). */
  const emailGrantOf = (req: Request, write: Omit<Parameters<typeof emailGrantAfterWrite>[1], 'requester'>): Promise<EmailGrantAnswer> =>
    emailGrantAfterWrite({ storage, config }, { ...write, requester: requesterOf({ storage, config }, callerOf(req, config.nodeId, storage), req.auth?.app) });

  // ── GET /v1/extensions — List installed extensions ────────────
  router.get('/v1/extensions', optionalAuth(), async (req, res) => {
    try {
      // Lean: the answer names each action's id and method, never its script, so the scripts stay in
      // the database. This route answers without a sign-in, and a full read parsed every script of
      // every extension on each request (F-fdfde3c3bf; check:unbounded-lists holds it).
      const operator = await isOperatorCaller(storage, req.auth);
      const extensions = extensionsListedTo(await storage.listExtensions({ lean: true }), { auth: req.auth, operator });
      // Who calls each extension (apps and cortexes), from the dependency map: one read for the list.
      // An app or a cortex the reader may not see is not named; the counts go to everyone.
      const deps = await dependencyIndex(storage);
      const { visible, cortexes } = await namesForReader(storage, config.nodeId, { auth: req.auth, operator });
      res.json(success(config.nodeId, {
        extensions: extensions.map(ext => ({
          // `name` as the manifest gives it, plus `owner`, `full_name` and `stored_name` (services/component-address/address.ts).
          ...nameFieldsOf(ext),
          version: ext.version,
          description: ext.description,
          author: ext.author,
          status: ext.status,
          // The list said nothing about whose an extension is, so a page listing "your" extensions
          // showed every owner's with a stop button the server then refused.
          installedBy: ext.installedBy,
          used_by: usedBySummary(deps.byExtension.get(ext.name), visible, cortexes),
          // The schedules the manifest declares (id, cron, action), so a list can say "runs on a
          // clock" without reading every extension's detail. Their last runs are the scheduler's.
          schedules: (Array.isArray(ext.config?.__schedules) ? ext.config.__schedules as Array<Record<string, unknown>> : [])
            .map(s => ({ id: s.id, cron: s.cron, action: s.action })),
          actionCount: ext.actions.length,
          actions: ext.actions.map(a => ({ id: a.id, method: a.method })),
          requiredApis: ext.requiredApis,
          federation: ext.federation,
          instances: ext.instances ?? null,
          workspace: workspaceDeclarationOf(ext),
          person_data: personDataOf(ext.config),
          // Which of the caller's vault secrets the scripts send where, and why: public, like the source.
          uses_secrets: usesSecretsOf(ext.config),
          // The installer's own secrets the extension uses for every caller, by name (shared-vault-secrets.ts).
          shared_vault_secrets: sharedVaultNames(ext.config),
          installedAt: ext.installedAt,
          activatedAt: ext.activatedAt,
        })),
        total: extensions.length,
      }, [
        { description: 'Install a new extension', method: 'POST', url: '/v1/extensions' },
      ]));
    } catch (err) {
      logger.error('Failed to list extensions', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to list extensions'));
    }
  });

  // ── POST /v1/extensions — Install extension from YAML manifest + JS scripts ──
  router.post('/v1/extensions', requireAuth(), validateBody(ExtensionInstallSchema, config.nodeId), async (req, res) => {
    try {
      const isOperator = await isOperatorCaller(storage, req.auth);

      if (!(await hasExtWritePermission(req, config, storage))) {
        res.status(403).json(error(config.nodeId, 'INSUFFICIENT_ROLE', await extWriteRefusalText(req, config, storage)));
        return;
      }

      // ── PRESIGNED MODE ── mirrors POST /v1/apps: mint an upload URL, install on PUT.
      // Without this the ONLY way to get an extension upload token was the MCP tool, which forces
      // a ~1000-char JWT through whoever is driving; over REST the mint and the PUT can live in one
      // command and the credential is never transcribed. `update`/`activate` ride in the token meta
      // (PRESIGNED_META_KEYS) — writing that meta by hand is what dropped them before.
      if ((req.body as { mode?: string }).mode === 'presigned') {
        const maxBytes = config.extensionMaxCodeSizeKb * 1024 * 50;
        const token = await generateUploadToken({
          sub: resolveIdentity(req.auth!, config.nodeId),
          utype: 'extension',
          meta: buildUploadMeta('extension', req.body as Record<string, unknown>),
          maxBytes,
          contentType: 'application/zip',
        });
        res.json(success(config.nodeId, {
          mode: 'upload',
          upload_url: `${config.baseUrl}/v1/upload/${token}`,
          upload_method: 'PUT',
          content_type: 'application/zip',
          max_size_bytes: maxBytes,
          expires_in_seconds: 3600,
          zip_structure: 'manifest.yaml at root, scripts in scripts/ directory',
        }));
        return;
      }

      const { manifest: manifestYaml, scripts } = req.body as {
        manifest?: string;
        scripts?: Record<string, string>;
      };

      // Debug: log what we received
      logger.info('Extension install request', {
        hasManifest: !!manifestYaml,
        manifestLength: manifestYaml?.length || 0,
        scriptKeys: scripts ? Object.keys(scripts) : [],
        scriptSizes: scripts ? Object.fromEntries(Object.entries(scripts).map(([k, v]) => [k, typeof v === 'string' ? v.length : typeof v])) : {},
      });

      // Validate the payload + build the record (shared with PUT upsert).
      // The last argument decides whether this manifest may set emailPolicy. Only an operator
      // grants unrestricted email, which is what the capability always claimed and never checked.
      const built = buildExtensionRecordFromManifest(
        manifestYaml, scripts, await limitsFor({ storage, config }, `${req.auth!.owner}@${config.nodeId}`), req.auth!.owner, new Date().toISOString(),
        isOperator,
      );
      if (!built.ok) {
        res.status(built.status).json(error(config.nodeId, built.code, built.message));
        return;
      }
      const record = built.record;

      // Where it lands (services/component-address/address.ts): the plain name while it is free, else
      // `<owner>/<name>`, and `notice` then says so.
      // POST never replaces an installed extension; PUT is the door for a redeploy. The check stays
      // here because the answer is this route's: a conflict, not an offer to upsert.
      const { existing: existingExt, notice } = await placeExtensionInstall(storage, { owner: req.auth!.owner as string, operator: isOperator }, record);
      const name = record.name;
      if (existingExt) {
        res.status(409).json(error(config.nodeId, 'ALREADY_EXISTS',
          `Extension "${name}" is already installed`));
        return;
      }

      // The install ceilings, the secret encryption and the EXCHANGE projection are one
      // implementation (services/extension/lifecycle.ts) because aimeat_extension_install does the
      // same act and answers to the same numbers.
      const written = await writeExtensionRecord({ storage, config, scheduler }, record, {
        existing: null,
        ownerName: req.auth!.owner as string,
        actor: req.auth!.sub,
        isOperator,
      });
      if (!written.ok) {
        // A refusal may carry details, and ODPS_FIELD_TOO_LONG does: which field, how long, the cap, the room.
        res.status(written.status).json(error(config.nodeId, written.code, written.message, written.status, 'details' in written ? written.details : undefined));
        return;
      }
      const created = written.record;
      logger.info(`Extension installed: ${created.name}`, { version: created.version, by: req.auth!.owner });

      const emailGrant = await emailGrantOf(req, { manifestYaml, isOperator, written: created, before: null });
      res.status(201).json(success(config.nodeId, {
        extension: shownExtension(created), ...warningsOf(written.notice ?? notice, [...(built.warnings ?? []), ...emailGrant.warnings]),
        ...emailGrant.answer,
      }, [
        { description: 'Activate extension', method: 'POST', url: `/v1/extensions/${addressSegment(created.name)}/activate` },
        { description: 'View extension details', method: 'GET', url: `/v1/extensions/${addressSegment(created.name)}` },
        { description: 'Run an action (the address apps call)', method: 'POST', url: `/v1/ext/${addressSegment(created.name)}/<actionId>` },
      ]));
    } catch (err) {
      logger.error('Failed to install extension', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to install extension'));
    }
  });

  // ── PUT /v1/extensions/:name — idempotent upsert (create, or replace in place) ──
  // Redeploy without a destructive DELETE. Updating an existing extension keeps its identity,
  // its ext:{name} namespace memory, and its instances; the action scripts + manifest are
  // swapped atomically (single-row UPDATE), so the next /v1/ext/... call runs the new code and
  // the action endpoint never disappears mid-redeploy. For an active extension, schedules are
  // re-registered from the new manifest and @activate jobs re-run (the init equivalent of the
  // old DELETE→re-POST→activate). Identical bytes are a safe 200 no-op. Updating never consumes
  // a quota slot. Create requires ext:write (like POST); update requires owning the extension.
  router.put('/v1/extensions/:name', requireAuth(), validateBody(ExtensionInstallSchema, config.nodeId), async (req, res) => {
    try {
      const address = req.params.name as string;
      const { manifest: manifestYaml, scripts } = req.body as { manifest?: string; scripts?: Record<string, string> };
      // The record this lands on (services/component-address/address.ts): a full `<owner>/<name>` is that record
      // or the alias of a bare one; a plain name is the bare record when it is the caller's or the caller
      // is the operator, else the caller's own `<caller>/<name>`, made below when there is none.
      const callerOwner = req.auth!.owner as string;
      const isOperator = await isOperatorCaller(storage, req.auth);
      const installer = { owner: callerOwner, operator: isOperator, replacesOthers: isOperator };
      const target = splitComponentAddress(address);
      const existing = await extensionToUpdate(storage, installer, address);
      if (!existing && target && target.owner !== callerOwner) {
        res.status(403).json(error(config.nodeId, 'NAMESPACE_DENIED',
          `"${address}" is in the namespace of the account "${target.owner}". Install it under your own name, "${callerOwner}/${target.name}".`));
        return;
      }
      let name = existing ? existing.name : address;

      // Permission: create mirrors POST (ext:write / install role); update requires ownership.
      if (!existing) {
        if (!(await hasExtWritePermission(req, config, storage))) {
          res.status(403).json(error(config.nodeId, 'INSUFFICIENT_ROLE', await extWriteRefusalText(req, config, storage)));
          return;
        }
      } else if (!(await mayManageInstalledExt(req, config, storage, existing.installedBy, { action: 'update', subject: name, writesCode: true }))) {
        res.status(403).json(error(config.nodeId, 'INSUFFICIENT_ROLE', await codeWriteRefusalText(req, config, storage, existing.installedBy)));
        return;
      }

      // Validate + build the record. Preserve the original installer/timestamp on update.
      const built = buildExtensionRecordFromManifest(
        manifestYaml, scripts, await limitsFor({ storage, config }, `${existing ? existing.installedBy : req.auth!.owner}@${config.nodeId}`),
        existing ? existing.installedBy : req.auth!.owner,
        existing ? existing.installedAt : new Date().toISOString(),
        isOperator,
      );
      if (!built.ok) {
        res.status(built.status).json(error(config.nodeId, built.code, built.message));
        return;
      }
      const record = built.record;

      // metadata.name identifies the resource — it must match the URL (the URL may carry the owner).
      if (record.name !== shortNameOf(address)) {
        res.status(400).json(error(config.nodeId, 'NAME_MISMATCH',
          `Manifest metadata.name "${record.name}" does not match URL name "${address}"`));
        return;
      }
      // The stored name: the existing record's, or for a new one the plain name while it is free (the
      // installer's `<owner>/<name>` when asked for in full or when the plain one is another account's).
      if (target) record.name = address;
      const placed = existing ? null : await placeExtensionInstall(storage, installer, record);
      name = existing ? existing.name : record.name;
      record.name = name;

      // The whole write — the install ceilings on a create, the secret carry-forward, the no-op
      // shortcut, the in-place swap with its EXCHANGE re-projection and the re-initialisation of an
      // active extension — is services/extension/lifecycle.ts, because aimeat_extension_install does
      // the same act. This handler decides who may write and how the answer reads.
      const written = await writeExtensionRecord({ storage, config, scheduler }, record, {
        existing: existing ?? null,
        ownerName: req.auth!.owner as string,
        actor: req.auth!.sub,
        isOperator,
      });
      if (!written.ok) {
        res.status(written.status).json(error(config.nodeId, written.code, written.message, written.status, 'details' in written ? written.details : undefined));
        return;
      }
      name = written.record.name;
      const emailGrant = await emailGrantOf(req, { manifestYaml, isOperator, written: written.record, before: written.replaced ?? null });
      const warned = {
        ...warningsOf(written.notice ?? placed?.notice, [...(built.warnings ?? []), ...emailGrant.warnings]),
        ...emailGrant.answer,
      };

      if (written.action === 'installed') {
        logger.info(`Extension installed via upsert: ${name}`, { version: written.record.version, by: req.auth!.owner });
        res.status(201).json(success(config.nodeId, { extension: shownExtension(written.record), action: 'created', ...warned }, [
          { description: 'Activate extension', method: 'POST', url: `/v1/extensions/${addressSegment(name)}/activate` },
          { description: 'View extension details', method: 'GET', url: `/v1/extensions/${addressSegment(name)}` },
        ]));
        return;
      }

      // Identical derived bytes ⇒ 200 no-op, and nothing was re-run.
      if (written.action === 'unchanged') {
        res.json(success(config.nodeId, { extension: shownExtension(written.record), action: 'unchanged', message: 'Extension is already up to date', ...carriedConfigAnswer(written) }, [
          { description: 'View extension details', method: 'GET', url: `/v1/extensions/${addressSegment(name)}` },
        ]));
        return;
      }

      logger.info(`Extension upserted: ${name}`, { version: record.version, by: req.auth!.sub, reinitialized: written.reinitialized });
      res.json(success(config.nodeId, { extension: shownExtension(written.record), action: 'updated', reinitialized: written.reinitialized, ...carriedConfigAnswer(written), ...warned }, [
        { description: 'Execute an action', method: 'POST', url: `/v1/ext/${addressSegment(name)}/<actionId>` },
        { description: 'View extension details', method: 'GET', url: `/v1/extensions/${addressSegment(name)}` },
      ]));
    } catch (err) {
      logger.error('Failed to upsert extension', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to upsert extension'));
    }
  });

  // ── GET /v1/extensions/:name — Get extension detail ────────────
  router.get('/v1/extensions/:name', optionalAuth(), async (req, res) => {
    try {
      const asked = req.params.name as string;
      // The caller's reading first; a published app's plain name that means nothing to them may be its owner's.
      const ext = await extensionKnownTo(storage, await findExtension(storage, asked, req.auth?.owner)
        ?? await findExtension(storage, asked, await nameReaderOfRequest({ storage, config }, req, asked)), req.auth);
      const name = ext?.name ?? asked;
      if (!ext) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found`));
        return;
      }

      // ?full=true includes scriptContent. Allowed for operator, owner, or
      // an agent of the installing owner that carries ext:write — so agents
      // can introspect what they installed without leaking scripts publicly.
      // ?source=true answers the same source inside one tool answer, each script once, and ?script=
      // one script of it (services/extension/source-answer.ts); both pass the same check.
      const script = typeof req.query.script === 'string' ? req.query.script : undefined;
      const inOneAnswer = req.query.source === 'true' || script !== undefined;
      const wantFull = req.query.full === 'true' || inOneAnswer;
      if (wantFull) {
        if (!req.auth || isAnonymousPrincipal(req.auth)) {
          res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Script content requires authentication'));
          return;
        }
        if (!(await mayManageInstalledExt(req, config, storage, ext.installedBy, { action: 'read-source', subject: name }))) {
          res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Script content requires owner/operator or ext:write scope'));
          return;
        }
      }
      if (script !== undefined) {
        const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
        if (!Number.isInteger(offset) || offset < 0) {
          res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'offset is a whole number, 0 or more: the next_offset of the part before.'));
          return;
        }
        const part = extensionScript(ext, script, offset, toolAnswerBudgetChars(config));
        if (!part) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', noSuchScript(ext, script))); return; }
        res.json(success(config.nodeId, part));
        return;
      }
      const includeScripts = wantFull && !inOneAnswer;
      const files = inOneAnswer ? scriptFilesOf(ext) : null;

      const detail = {
          ...withOwnerFields(ext),
          // installedByPrincipal stays in the answer: which principal (the person or which of their
          // agents) wrote the code is public provenance, the same writer GET :name/versions names
          // (Jouni, 2026-10-25). The read authority says only whether this owner narrowed
          // something, which is their business, and it is served with its meaning on
          // GET /v1/extensions/:name/unattended-reader behind requireOwnerPrincipal.
          unattendedReadAuthority: undefined,
          // What the manifest declared under `workspace:`, so an app author can see whether the
          // extension may act on the caller's organism workspace without reading its config.
          workspace: workspaceDeclarationOf(ext),
          // What it keeps about and reads from the person it runs for; null says it declares nothing.
          person_data: personDataOf(ext.config),
          // Which of the caller's vault secrets the scripts send where, and why: public, like the source.
          uses_secrets: usesSecretsOf(ext.config),
          // The installer's own secrets the extension uses for every caller, by name (shared-vault-secrets.ts).
          shared_vault_secrets: sharedVaultNames(ext.config),
          // The kept versions, newest first; `/v1/ext/<name>@<version>/<action>` runs one of them.
          versions: (await listVersions(storage, 'extension', name)).map(v => ({ version: v.version, created_at: v.createdAt })),
          // Secrets masked; what the owner set only to the owner and the operator (config-shown.ts).
          config: await shownConfig(storage, config, ext, req.auth),
          actions: ext.actions.map(a => ({
            id: a.id,
            method: a.method,
            path: a.path,
            inputSchema: a.inputSchema,
            outputSchema: a.outputSchema,
            ...(includeScripts ? { scriptContent: a.scriptContent } : {}),
            ...(files ? { script: files.get(a.id) } : {}),
          })),
      };
      // With the scripts, the manifest and the scripts map that install it again as it is
      // (services/extension/manifest-export.ts); a secret's value is not in it.
      const source = includeScripts ? manifestOfRecord(ext)
        : inOneAnswer ? extensionSource(ext, toolAnswerBudgetChars(config) - JSON.stringify(detail).length) : {};
      res.json(success(config.nodeId, { extension: { ...detail, ...source } }, [
        { description: 'Activate extension', method: 'POST', url: `/v1/extensions/${addressSegment(name)}/activate` },
        { description: 'Deactivate extension', method: 'POST', url: `/v1/extensions/${addressSegment(name)}/deactivate` },
        { description: 'Uninstall extension', method: 'DELETE', url: `/v1/extensions/${addressSegment(name)}` },
      ]));
    } catch (err) {
      logger.error('Failed to get extension', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to get extension'));
    }
  });

  // ── GET /v1/extensions/:name/versions — the kept versions, newest first ──
  router.get('/v1/extensions/:name/versions', requireAuth(), requireAnyScope('memory:read', 'app:write', 'cortex:write'), async (req, res) => {
    const ext = await extensionKnownTo(storage, await findExtension(storage, req.params.name as string, req.auth?.owner), req.auth);
    const name = ext?.name ?? (req.params.name as string);
    if (!ext) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found`));
      return;
    }
    const versions = await listVersions(storage, 'extension', name);
    res.json(success(config.nodeId, {
      name, current: ext.version,
      versions: versions.map(v => ({ version: v.version, created_at: v.createdAt, created_by: v.createdBy, bytes: v.bytes, call_url: `/v1/ext/${encodeURIComponent(name)}@${v.version}/{action}` })),
      total: versions.length,
    }));
  });

  // ── GET /v1/extensions/:name/actions/:actionId — Get action script content ──
  router.get('/v1/extensions/:name/actions/:actionId', requireAuth(), requireScope('ext:write'), async (req, res) => {
    try {
      const actionId = req.params.actionId as string;
      const ext = await extensionKnownTo(storage, await findExtension(storage, req.params.name as string, req.auth?.owner, 'manage'), req.auth);
      const name = ext?.name ?? (req.params.name as string);
      if (!ext) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found`));
        return;
      }
      // Same gate the PATCH below has carried all along. This returns scriptContent — the whole
      // implementation of somebody's extension, secrets it reads and API it calls included — and
      // the only thing standing in front of it was the ext:write scope, which an owner session
      // bypasses. So any account on the node could read any other account's source. The write was
      // gated and the read was not, on the same resource, in the same file.
      if (!(await mayManageInstalledExt(req, config, storage, ext.installedBy, { action: 'read-source', subject: name }))) {
        res.status(403).json(error(config.nodeId, 'INSUFFICIENT_ROLE', 'Not authorized'));
        return;
      }
      const action = ext.actions.find(a => a.id === actionId);
      if (!action) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Action "${actionId}" not found in extension "${name}"`));
        return;
      }
      res.json(success(config.nodeId, {
        action: {
          id: action.id,
          method: action.method,
          path: action.path,
          inputSchema: action.inputSchema,
          outputSchema: action.outputSchema,
          scriptContent: action.scriptContent,
        },
      }));
    } catch (err) {
      logger.error('Failed to get action script', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to get action script'));
    }
  });

  // ── PATCH /v1/extensions/:name/actions/:actionId — Update action script ──
  router.patch('/v1/extensions/:name/actions/:actionId', requireAuth(), async (req, res) => {
    try {
      const actionId = req.params.actionId as string;
      const ext = await extensionKnownTo(storage, await findExtension(storage, req.params.name as string, req.auth?.owner, 'manage'), req.auth);
      const name = ext?.name ?? (req.params.name as string);
      if (!ext) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found`));
        return;
      }

      // Allow operator always; the original owner (or one of their agents
      // carrying ext:write) only on their own installed extensions.
      if (!(await mayManageInstalledExt(req, config, storage, ext.installedBy, { action: 'update-script', subject: name }))) {
        res.status(403).json(error(config.nodeId, 'INSUFFICIENT_ROLE', await codeWriteRefusalText(req, config, storage, ext.installedBy)));
        return;
      }
      // An action script is code; on an extension a managed package install owns it comes from the
      // package (services/managed-install/package-managed.ts).
      const managed = await managedChangeRefusal(storage, ext.installedBy, 'extension', name, 'code');
      if (managed) {
        res.status(managed.status).json(error(config.nodeId, managed.code, managed.message, managed.status, managed.details));
        return;
      }
      const actionIdx = ext.actions.findIndex(a => a.id === actionId);
      if (actionIdx === -1) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Action "${actionId}" not found in extension "${name}"`));
        return;
      }

      const body = req.body as Record<string, unknown>;
      const scriptContent = body.scriptContent as string | undefined;
      if (!scriptContent || typeof scriptContent !== 'string') {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'scriptContent (string) is required'));
        return;
      }

      // Enforce size limit
      const sizeKb = Buffer.byteLength(scriptContent, 'utf8') / 1024;
      if (sizeKb > config.extensionMaxCodeSizeKb) {
        res.status(400).json(error(config.nodeId, 'CODE_TOO_LARGE',
          `Script is ${sizeKb.toFixed(1)}KB, max is ${config.extensionMaxCodeSizeKb}KB`));
        return;
      }

      // Update the action's script
      const updatedActions = [...ext.actions];
      updatedActions[actionIdx] = { ...updatedActions[actionIdx], scriptContent };
      // The code the actions store together stays under the ceiling every install path holds
      // (services/extension-record/manifest-bounds.ts). Refused before anything is written.
      const tooMuchCode = storedCodeRefusal(updatedActions, config);
      if (tooMuchCode) {
        res.status(tooMuchCode.status).json(error(config.nodeId, tooMuchCode.code, tooMuchCode.message));
        return;
      }

      // The same script again changes nothing, so it keeps the version it has.
      if (ext.actions[actionIdx].scriptContent === scriptContent) {
        res.json(success(config.nodeId, { action: { id: actionId, scriptContent }, version: ext.version, unchanged: true }));
        return;
      }

      // A changed script is a NEW VERSION (secaudit 2026-09, A6-7). `name@<version>` is an address
      // apps pin, and the version this replaces stays what a caller pinned to it runs. The caller may
      // name the new version; otherwise it is the next one not kept yet (1.1.0 → 1.1.1), and the
      // answer says which. Refused before anything is written.
      const asked = typeof body.version === 'string' ? body.version.trim() : undefined;
      if (asked !== undefined && !isPinnableVersion(asked)) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR',
          `version "${asked.length > 64 ? `${asked.slice(0, 64)}…` : asked}" cannot be pinned. A version starts with a digit and holds letters, digits, dots, plus and minus, like 1.2.1, in at most ${EXT_VERSION_MAX_LENGTH} characters.`));
        return;
      }
      const version = asked ?? await nextFreeVersion(storage, 'extension', name, ext.version);
      const kept = version === ext.version
        ? versionExistsRefusal('extension', name, version)
        : await keptVersionRefusal(storage, 'extension', name, version, extensionCodeOf({ ...ext, actions: updatedActions }));
      if (kept) {
        res.status(kept.status).json(error(config.nodeId, kept.code, kept.message));
        return;
      }

      // Changed code falls under the first-use rules: the mark old code keeps goes with it
      // (services/extension/first-use-keep.ts). The operator's grant to email any address was given
      // to the earlier code: for code a caller that is not an operator caller wrote, it is held back
      // and the operators are asked to confirm it (secaudit2026oct22; Jouni, 2026-10-25). Meanwhile
      // the extension emails under the normal recipient rules.
      const keptConfig = { ...withoutFirstUseKeep(ext.config ?? {}) };
      const isOperator = await isOperatorCaller(storage, req.auth);
      if (!isOperator && grantsUnrestrictedEmail(keptConfig)) delete keptConfig[EMAIL_POLICY_KEY];
      // The script is new code, so the record names who wrote it, as writeExtensionRecord and the ZIP
      // upload do on every code write: the unattended secret first use and file reach read it
      // (secaudit2026oct22). The same value the install routes stamp.
      // Resolved, so an owner session stamps its GHII rather than the bare name; every reader of the
      // field tells an account from an agent by the `#` alone (services/extension/system-run.ts), so
      // the two read alike (Semgrep owner-data-must-resolve-identity, code scanning 1765).
      const writer = resolveIdentity(req.auth!, config.nodeId);
      // The config laid over the one stored now, on its version: a node mark written since `ext` was
      // read (the operator's code hold, the shared vault list) is kept (config-write.ts; remark 5).
      const swap = await replaceExtensionConfig(storage, name, {
        base: ext.config, next: keptConfig, also: { actions: updatedActions, version, installedByPrincipal: writer },
        // New code: an email grant written after `ext` was read was given to the earlier code and does
        // not pass to this script (config-write.ts newCode; change proof, portion 26).
        newCode: true,
      });
      if (swap) {
        await snapshotExtensionVersion(storage, swap.record, writer)
          .catch(err => logger.warn('PATCH action script: version not kept', { name, version, error: String(err) }));
      }

      logger.info(`Action script updated: ${name}/${actionId}`, { by: req.auth!.sub, sizeKb: sizeKb.toFixed(1), version });
      // The grant held back above, or a question that still waits: the operators are asked about this code.
      // An operator's own script change leaves a waiting question on the code it names.
      const emailGrant = swap
        ? await emailGrantOf(req, { manifestYaml: null, isOperator, written: swap.record, before: swap.replaced, moveWaiting: !isOperator })
        : { answer: {}, warnings: [] };
      const warnings = [...(emailGrant.answer.approval_warnings ?? []), ...emailGrant.warnings.map(message => ({ code: 'EMAIL_GRANT_REMOVED', message }))];

      res.json(success(config.nodeId, {
        action: {
          id: actionId,
          scriptContent,
        },
        version,
        previous_version: ext.version,
        ...(emailGrant.answer.approval_request ? { approval_request: emailGrant.answer.approval_request } : {}),
        ...(warnings.length ? { warnings } : {}),
      }));
      emitChange('extensions');
    } catch (err) {
      logger.error('Failed to update action script', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to update action script'));
    }
  });

  // ── DELETE /v1/extensions/:name — Uninstall extension ──────────
  router.delete('/v1/extensions/:name', requireAuth(), async (req, res) => {
    try {
      const ext = await extensionKnownTo(storage, await findExtension(storage, req.params.name as string, req.auth?.owner, 'manage'), req.auth);
      const name = ext?.name ?? (req.params.name as string);
      if (!ext) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found`));
        return;
      }

      // Allow operator always; the original owner (or one of their agents
      // carrying ext:write) only on their own installed extensions.
      if (!(await mayManageInstalledExt(req, config, storage, ext.installedBy, { action: 'delete', subject: name }))) {
        res.status(403).json(error(config.nodeId, 'INSUFFICIENT_ROLE', 'Not authorized'));
        return;
      }

      // The scheduled jobs, the ext:{name} namespace and each instance's namespace go with the row.
      // One implementation (services/extension/lifecycle.ts): aimeat_extension_delete deleted only
      // the row, so an extension uninstalled by an agent left its cron jobs and its data behind.
      // Somebody else's extension: the act needs a reason and is kept as the node's decision (moderation/decision.ts).
      const reason = (req.body as { reason?: unknown } | undefined)?.reason ?? req.query.reason;
      const gate = await actGate({ storage, config }, req.auth!, { type: 'extension', id: name, owner: ext.installedBy }, 'delete', reason);
      if (gate) {
        res.status(gate.status).json(error(config.nodeId, gate.code, gate.message));
        return;
      }
      await uninstallExtension({ storage, config, scheduler }, name);
      await actDone({ storage, config }, req.auth!, { type: 'extension', id: name, owner: ext.installedBy }, 'delete', reason);
      logger.info(`Extension uninstalled: ${name}`, { by: req.auth!.sub });

      res.json(success(config.nodeId, { deleted: name }, [
        { description: 'List extensions', method: 'GET', url: '/v1/extensions' },
      ]));
    } catch (err) {
      logger.error('Failed to uninstall extension', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to uninstall extension'));
    }
  });

  // ── POST /v1/extensions/:name/activate — Activate extension ────
  // Owner role bypasses scope checks; agents need 'ext:write' (or 'ext:*' / '*').
  router.post('/v1/extensions/:name/activate', requireAuth(), requireScope('ext:write'), async (req, res) => {
    try {
      const ext = await extensionKnownTo(storage, await findExtension(storage, req.params.name as string, req.auth?.owner, 'manage'), req.auth);
      const name = ext?.name ?? (req.params.name as string);
      if (!ext) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found`));
        return;
      }

      // Ownership: owner sessions bypass requireScope, so guard activate the same way as
      // update/delete — only the installing owner (or an operator) may toggle it.
      if (!(await mayManageInstalledExt(req, config, storage, ext.installedBy, { action: 'activate', subject: name }))) {
        res.status(403).json(error(config.nodeId, 'INSUFFICIENT_ROLE', 'Not authorized'));
        return;
      }

      // Code a package brought in under install role operator waits for an operator; an operator
      // switching it on is that approval (services/extension/code-hold.ts).
      const isOperator = await isOperatorCaller(storage, req.auth);
      const held = codeHoldRefusal(ext, isOperator);
      if (held) {
        res.status(held.status).json(error(config.nodeId, held.code, held.message, held.status, { request_id: held.request_id }));
        return;
      }

      // Status, the schedules the manifest declares, and the @activate jobs — one implementation
      // (services/extension/lifecycle.ts), because aimeat_extension_activate wrote only the status
      // and left the extension switched on with its clock never started.
      // What a moderator decided against is not switched on by its owner while the decision stands.
      const gate = await actGate({ storage, config }, req.auth!, { type: 'extension', id: name, owner: ext.installedBy }, 'on');
      if (gate) {
        res.status(gate.status).json(error(config.nodeId, gate.code, gate.message));
        return;
      }
      const refusedSchedules: string[] = [];
      const updated = await activateExtension({ storage, config, scheduler }, isOperator ? await takeHoldOff(storage, ext) : ext, req.auth!.sub, { refusedSchedules });

      logger.info(`Extension activated: ${name}`, { by: req.auth!.sub });
      // A manifest schedule left out at schedules.max_per_owner is said, not only logged.
      const limited = scheduleLimitWarning(name, refusedSchedules, (await limitsFor({ storage, config }, `${ext.installedBy}@${config.nodeId}`)).scheduleMaxPerOwner);

      // Capability aggregation deferred to explicit admin trigger to avoid race conditions
      res.json(success(config.nodeId, { extension: shownExtension(updated), ...(limited ? { warnings: [limited] } : {}) }, [
        { description: 'Execute an action', method: 'POST', url: `/v1/ext/${addressSegment(name)}/<actionId>` },
        { description: 'Deactivate extension', method: 'POST', url: `/v1/extensions/${addressSegment(name)}/deactivate` },
      ]));
    } catch (err) {
      logger.error('Failed to activate extension', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to activate extension'));
    }
  });

  // ── POST /v1/extensions/:name/deactivate — Deactivate extension ──
  router.post('/v1/extensions/:name/deactivate', requireAuth(), requireScope('ext:write'), async (req, res) => {
    try {
      const ext = await extensionKnownTo(storage, await findExtension(storage, req.params.name as string, req.auth?.owner, 'manage'), req.auth);
      const name = ext?.name ?? (req.params.name as string);
      if (!ext) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found`));
        return;
      }

      // Ownership: only the installing owner (or an operator) may deactivate it.
      if (!(await mayManageInstalledExt(req, config, storage, ext.installedBy, { action: 'deactivate', subject: name }))) {
        res.status(403).json(error(config.nodeId, 'INSUFFICIENT_ROLE', 'Not authorized'));
        return;
      }

      // Status and the scheduled jobs together — one implementation, because
      // aimeat_extension_deactivate wrote only the status and left the cron firing.
      // Somebody else's extension: the act needs a reason and is kept as the node's decision (moderation/decision.ts).
      const reason = (req.body as { reason?: unknown } | undefined)?.reason ?? req.query.reason;
      const gate = await actGate({ storage, config }, req.auth!, { type: 'extension', id: name, owner: ext.installedBy }, 'off', reason);
      if (gate) {
        res.status(gate.status).json(error(config.nodeId, gate.code, gate.message));
        return;
      }
      const updated = await deactivateExtension({ storage, config, scheduler }, name);
      await actDone({ storage, config }, req.auth!, { type: 'extension', id: name, owner: ext.installedBy }, 'off', reason);

      logger.info(`Extension deactivated: ${name}`, { by: req.auth!.sub });

      res.json(success(config.nodeId, { extension: shownExtension(updated) }, [
        { description: 'Activate extension', method: 'POST', url: `/v1/extensions/${addressSegment(name)}/activate` },
      ]));
    } catch (err) {
      logger.error('Failed to deactivate extension', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to deactivate extension'));
    }
  });
}
