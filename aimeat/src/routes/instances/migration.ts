/**
 * @file src/routes/instances/migration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Instance migration routes — generate AI migration prompts (analyze + migrate)
 *   and apply a migration to an instance (replace/skip/custom/install_new actions).
 *   Extracted from src/routes/instances.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-26 — migration-prompt answers another account's install as one that does not exist (consumer
 *     accounts phase 3).
 *   2026-12-26 — migration-prompt answers 404 for a new version the account may not read, and shows the
 *     owner's records by the memory routes' rule, with `omitted` and `note` when it left some out
 *     (security review portion 73, F-2bd4837c06, F-03e8f91171).
 *   v1.9.1 — 2026-12-05 — The update and apply-migration take `dependency_instances` (which copy of a named
 *     package to use when there is more than one); 409 DEPENDENCY_CHOICE_NEEDED carries `choices`.
 *   v1.9.0 — 2026-12-05 — The routes take the federation peers, so an update or a migration can fetch a
 *     package the target version names in `expects.packages` (package-dependencies.ts).
 *   v1.8.0 — 2026-10-31 — migration-prompt answers 402 PURCHASE_REQUIRED for a package its author sells
 *     to accounts when the owner holds no paid purchase of it (package-account-entitlement.ts).
 *   v1.7.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): packages:write on POST /v1/instances/:id/migration-prompt. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.6.0 — 2026-09-29 — TARGET-082 V4: migration-prompt reads the owner's live component content
 *     through fetchComponentContentForAi with the caller's ContentReader; a memory or translation
 *     record that may not reach a model answers CLASSIFIED (403) and no prompt is composed.
 *   v1.5.0 — 2026-09-25 — apply-migration and update answer 202 with a request for the owner when an
 *     agent or an app grant lacks the words a memory part needs, instead of 403.
 *   v1.4.0 — 2026-09-24 — apply-migration and update hand the session's roles and scopes to the
 *     service, which asks them for a memory component that writes into the owner's memory.
 *   v1.3.0 — 2026-09-14 — requireLocalSession on all three doors, as on the rest of the instance
 *     surface: the owner comparison reads `req.auth.owner`, which a federated session carries as
 *     the local part of the visitor's HOME name.
 *   v1.2.1 — 2026-09-12 — The same bare-name trap the v1.2.0 entry below describes is now closed at
 *     its source: resolveGhii takes the node and no longer accepts a fallback identity from a
 *     caller, so a route cannot hand it `sub` by accident. wish-identity-gate-sees-resolveghii.
 *   v1.2.0 — 2026-09-05 — The apply-migration body moves to services/packages/install/internal/package-migrate.ts, so the
 *     whole-instance update act runs the same loop rather than a second copy of it. Three defects
 *     went with it, argued in that file: the cortex and extension rewrites were never repeated, a
 *     newly added component got a name nothing could address, and a refused registration was
 *     recorded as a success. Here, the migration prompt now reads the owner's live content through
 *     their GHII: it was passing `sub`, which for an owner session is the bare name, so the lookup
 *     missed and the AI was handed the ORIGINAL content and asked to preserve changes in it.
 *   v1.1.0 — 2026-08-10 — replace/custom validate the supplied content before anything is deleted.
 *     This road deletes the existing component and then registers the new one, which was safe only
 *     while registration accepted anything; it does not any more.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/instances.ts (max-file-lines)
 */

import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { requireAuth, requireScope, requireLocalSession } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { fetchComponentContentForAi } from '../../services/component/content.js';
import { readerFor } from '../../services/classification/reader.js';
import { ClassificationError } from '../../services/classification/labels.js';
import { resolveGhii } from '../../utils/ghii-resolver.js';
import { migrateOrRequest, updateOrRequest, requestedBody } from '../../services/packages/install/package-install-requests.js';
import { actCallerOf } from './install-requests.js';
import { callerOf } from '../../middleware/caller.js';
import type { CallerContext } from '../../services/caller-context.js';
import { computeHash } from '../../services/component/registrar.js';
import { packageVisibleTo } from '../../services/packages/compose/package-read.js';
import { ownerScopeViewAdmitting, readsAsOwner, readAsOwnerOmitted } from '../../services/owner-scope/scope-read.js';
import { shownMemoryValue } from '../../services/secret/records.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { refuseOtherAccountsInstance } from '../../services/managed-install/instance-known-to.js';
import { purchaseRefusal } from '../../services/packages/sale/package-account-entitlement.js';
import type { PeerInfo } from '../../services/federation.js';

// ── What the prompt shows of the owner's memory ───────────────────────

/**
 * The owner's records a migration prompt shows this caller, by the rule GET /v1/memory/:key applies to
 * the same caller: the owner, an app grant and an agent that reads as the owner see them all, another
 * agent the ones open to it, and a caller without memory:read only the public ones. A credential
 * record shows that it is set, never its value.
 */
async function ownerRecordsShownTo(storage: Storage, caller: CallerContext, records: MemoryRecord[]): Promise<MemoryRecord[]> {
  const shown = caller.has('memory:read')
    ? await ownerScopeViewAdmitting(storage, records, caller.principal, readsAsOwner(caller))
    : records.filter(r => r.visibility === 'public');
  return shown.map(r => ({ ...r, value: shownMemoryValue(r.key, r.value) }));
}

/** `omitted` and which permission shows the records, when the prompt left some out. */
function omittedNote(caller: CallerContext, omitted: number): { omitted?: number; note?: string } {
  const out = readAsOwnerOmitted(omitted);
  if (!omitted || caller.has('memory:read')) return out;
  return { omitted, note: `Only public records are in the prompts without the "memory:read" permission. ${out.note}` };
}

// ── Register migration routes ─────────────────────────────────────────

export function registerMigrationRoutes(
  router: Router,
  config: AimeatConfig,
  storage: Storage,
  peers: Map<string, PeerInfo> = new Map(),
): void {
  // POST /v1/instances/:id/migration-prompt — Generate AI migration prompts
  router.post('/v1/instances/:id/migration-prompt', requireAuth(), requireRestScope('packages:write'), requireLocalSession(), async (req, res) => {
    const id = req.params.id as string;
    const owner = req.auth!.owner;

    const instance = await storage.getInstance(id);
    if (!instance) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Instance not found: ${id}`));
      return;
    }
    if (instance.owner !== owner) {
      const refused = await refuseOtherAccountsInstance(storage, owner, id, 'Only the instance owner can generate migration prompts');
      res.status(refused.status).json(error(config.nodeId, refused.code, refused.message));
      return;
    }
    // A package its author sells: the newer version's content is for an account that holds a purchase.
    const unpaid = await purchaseRefusal(storage, instance.packageGroupId, owner);
    if (unpaid) {
      res.status(unpaid.status).json(error(config.nodeId, unpaid.code, unpaid.message));
      return;
    }

    const { components } = req.body ?? {};
    if (!Array.isArray(components) || components.length === 0) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        'components must be an array of componentId strings'));
      return;
    }

    // Get the installed PackageRecord (original version)
    const currentPkg = await storage.getPackage(instance.packageRecordId);
    if (!currentPkg) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND',
        'Original package version no longer exists'));
      return;
    }

    // Get the latest published version (target). A version this account may not read is answered as a
    // missing one, as the update and the migration answer it.
    const latestPkg = await storage.getLatestPublished(instance.packageGroupId);
    if (!latestPkg || !(await packageVisibleTo(storage, latestPkg, owner))) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND',
        'No published target version found'));
      return;
    }

    const promptOwnerGaii = await resolveGhii(storage, owner, config);
    const reader = readerFor({ storage, config }, req.auth);
    const currentCompMap = new Map(currentPkg.components.map(c => [c.id, c]));
    const latestCompMap = new Map(latestPkg.components.map(c => [c.id, c]));

    const analyzePromptParts: string[] = [];
    const migratePromptParts: string[] = [];
    const caller = callerOf(req, config.nodeId, storage);
    let omittedTotal = 0;

    for (const compId of components) {
      if (typeof compId !== 'string') continue;

      const original = currentCompMap.get(compId);
      const updated = latestCompMap.get(compId);

      if (!original || !updated) continue;

      // Fetch user's current version from native storage.
      //
      // THE GHII, NOT `sub`. For an owner session `sub` is the bare name, so the lookup missed every
      // time and the fallback below handed the AI the ORIGINAL content — it was asked to preserve
      // customisations it was never shown, and it had no way to say so.
      const installed = instance.installedComponents.find(ic => ic.componentId === compId);
      let userCurrentContent = original.content; // fallback
      let omitted = 0;
      if (installed) {
        // The prompt carries the owner's live content to a model, so the classification check
        // (useForAi) runs first; a refusal is this request's answer and no prompt is composed.
        let current: string | null;
        try {
          current = await fetchComponentContentForAi(
            storage, reader, installed.type, installed.registeredAs, promptOwnerGaii, {
              capability: 'migration-prompt',
              view: { isPackageContent: c => computeHash(c) === installed.originalHash, show: r => ownerRecordsShownTo(storage, caller, r), onOmitted: n => { omitted = n; } },
            },
          );
        } catch (e) {
          if (e instanceof ClassificationError) {
            res.status(e.status).json(error(config.nodeId, e.code, e.message));
            return;
          }
          throw e;
        }
        if (current !== null) userCurrentContent = current;
      }
      omittedTotal += omitted;
      const leftOut = `${omitted} record${omitted === 1 ? '' : 's'} of this component left out: the reader of this prompt may not read ${omitted === 1 ? 'it' : 'them'}`;

      // Phase 1: Analyze prompt
      analyzePromptParts.push(
        `You are an AIMEAT migration assistant.\n` +
        `\n` +
        `TASK: Analyze the user's customizations to identify what must be preserved during migration.\n` +
        `\n` +
        `PACKAGE: ${currentPkg.name} by ${currentPkg.author}\n` +
        `CURRENT VERSION: ${currentPkg.version}\n` +
        `TARGET VERSION: ${latestPkg.version}\n` +
        `\n` +
        `COMPONENT: ${compId} (${original.type})\n` +
        `\n` +
        `--- ORIGINAL (installed from package) ---\n` +
        `${original.content}\n` +
        `---\n` +
        `\n` +
        `--- USER'S CURRENT VERSION ---\n` +
        `${userCurrentContent}\n` +
        `---\n` +
        (omitted ? `NOTE: ${leftOut}. Do not report a missing record as one the user deleted.\n` : '') +
        `\n` +
        `INSTRUCTIONS:\n` +
        `1. Compare the two versions above\n` +
        `2. Identify CONTENT changes (data entries, text) — informational only\n` +
        `3. Identify FUNCTIONAL changes (code logic, configuration, layout) — these MUST be preserved\n` +
        `4. List each functional change with its location and purpose\n` +
        `\n` +
        `OUTPUT FORMAT (JSON):\n` +
        `{\n` +
        `  "contentChanges": [{ "description": "...", "location": "..." }],\n` +
        `  "functionalChanges": [{ "description": "...", "location": "...", "preserveReason": "..." }],\n` +
        `  "preserveList": ["concise summary of each thing to preserve"]\n` +
        `}`,
      );

      // Phase 2: Migrate prompt
      migratePromptParts.push(
        `You are an AIMEAT migration assistant.\n` +
        `\n` +
        `TASK: Merge the template update with the user's customizations.\n` +
        `\n` +
        `PACKAGE: ${currentPkg.name} — updating ${currentPkg.version} → ${latestPkg.version}\n` +
        `COMPONENT: ${compId} (${original.type})\n` +
        `\n` +
        `--- USER'S CHANGES TO PRESERVE ---\n` +
        `{analysis from Phase 1}\n` +
        `---\n` +
        `\n` +
        `--- NEW TEMPLATE VERSION (${latestPkg.version}) ---\n` +
        `${updated.content}\n` +
        `---\n` +
        `\n` +
        `RULES:\n` +
        `1. The user's functional changes listed above MUST be preserved in the output\n` +
        `2. The template's new features and fixes MUST be included\n` +
        `3. If a conflict cannot be resolved safely, return: { "conflict": true, "details": "..." }\n` +
        `4. Return the complete, ready-to-use component content\n` +
        (omitted ? `5. The user's version is not complete here, so do not merge this component. Return: { "conflict": true, "details": "${leftOut}" }\n` : '') +
        `\n` +
        `OUTPUT: The merged component content (full file, not a diff)`,
      );
    }

    if (analyzePromptParts.length === 0) {
      res.status(400).json(error(config.nodeId, 'NO_COMPONENTS',
        'None of these parts appear in both versions, so there is nothing to compare. Pick parts they share.'));
      return;
    }

    res.json(success(config.nodeId, {
      analyzePrompt: analyzePromptParts.join('\n\n---\n\n'),
      migratePrompt: migratePromptParts.join('\n\n---\n\n'),
      ...omittedNote(caller, omittedTotal),
    }));
  });

  // POST /v1/instances/:id/apply-migration — Apply migration to instance
  router.post('/v1/instances/:id/apply-migration', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
    const id = req.params.id as string;
    const owner = req.auth!.owner;
    const ownerGaii = await resolveGhii(storage, owner, config);
    const { targetVersion, components: migrationActions, dependency_instances: dependencyInstances } = req.body ?? {};

    const out = await migrateOrRequest({ storage, config, peers }, actCallerOf(req, owner, ownerGaii),
      { instanceId: id, targetVersion, actions: migrationActions, ...(dependencyInstances !== undefined ? { dependencyInstances } : {}) });

    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, 'choices' in out && out.choices ? { choices: out.choices } : undefined));
      return;
    }
    if ('kind' in out) {
      res.status(202).json(success(config.nodeId, requestedBody(out), [
        { description: 'Where this request stands', method: 'GET', url: `/v1/package-install-requests/${out.request.id}` },
      ]));
      return;
    }

    res.json(success(config.nodeId, out.outcome, [
      { description: 'View updated instance', method: 'GET', url: `/v1/instances/${id}` },
      { description: 'Check component status', method: 'GET', url: `/v1/instances/${id}/status` },
    ]));
  });

  // POST /v1/instances/:id/update — move a whole instance onto the latest version in one act.
  //
  // WHAT IT WILL NOT DO, AND WHY THAT IS THE FEATURE. A component the owner has edited is NOT
  // overwritten: it comes back in `needs_you` with the address of the prompt that merges it, and its
  // bytes are untouched. A component the new version DROPPED is reported and left alone, because
  // deleting somebody's copy of something is a separate act that deserves to be asked for. So this
  // door updates everything that can be updated safely and says plainly what still needs a person.
  //
  // dry_run answers the same shape and writes nothing, which is what lets a page say
  // "three update, one needs you" before anybody presses anything.
  router.post('/v1/instances/:id/update', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
    const id = req.params.id as string;
    const owner = req.auth!.owner;
    const ownerGaii = await resolveGhii(storage, owner, config);
    const out = await updateOrRequest({ storage, config, peers }, actCallerOf(req, owner, ownerGaii),
      { instanceId: id, dryRun: req.body?.dry_run === true, ...(req.body?.dependency_instances !== undefined ? { dependencyInstances: req.body.dependency_instances } : {}) });

    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, 'choices' in out && out.choices ? { choices: out.choices } : undefined));
      return;
    }
    if ('kind' in out) {
      res.status(202).json(success(config.nodeId, requestedBody(out), [
        { description: 'Where this request stands', method: 'GET', url: `/v1/package-install-requests/${out.request.id}` },
      ]));
      return;
    }

    res.json(success(config.nodeId, out.answer, [
      { description: 'Check component status', method: 'GET', url: `/v1/instances/${id}/status` },
      ...(out.answer.needsYou.length > 0
        ? [{ description: 'Merge the parts you edited', method: 'POST', url: `/v1/instances/${id}/migration-prompt` }]
        : []),
    ]));
  });
}
