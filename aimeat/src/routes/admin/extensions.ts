/**
 * @file src/routes/admin/extensions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operator-only admin routes for managing bundled extensions: it reads the
 *   `docs/extensions/` directory, exposes the catalogue of available extensions, and lets operators
 *   install/reinstall them, scaffold new ones, and edit action scripts.
 *
 * @structure
 *   - getBundledExtensionsDir/readBundledExtensions: discover + parse extension.yaml manifests on disk
 *   - adminExtensionsRouter: builds the Express router (all routes require operator role)
 *   - GET /available + /:name/install + /:name/reinstall: catalogue and install lifecycle
 *   - /scaffold, /:name/actions, GET|PUT /:name/scripts/:actionId: authoring endpoints
 *
 * @version-history
 *   2027-01-02 -- A script write without a body answers 400 VALIDATION_ERROR.
 *   2026-12-23 -- An install, a scaffold, a script written, an action added and a reinstall write the
 *     operator's usage line, and a reinstall of another account's extension is on that person's account
 *     feed (security review portion 45, F-337154b7e4).
 *   2026-12-17 -- GET /v1/admin/extensions/available reads the installed extensions lean, without their
 *     action scripts (security review portion 27, C5).
 *   v1.6.0 -- 2026-11-14 -- Every filesystem path built from a route value goes through
 *     extensionsPath(): the segment allowlist plus a resolve-and-prefix check against the bundled
 *     extensions directory (CodeQL js/path-injection). The scaffold writes the description as a JSON
 *     string, a valid YAML double-quoted scalar, so a backslash in it cannot break the manifest
 *     (js/incomplete-sanitization).
 *   v1.5.0 -- 2026-10-09 -- The bundled install and the reinstall build the record with
 *     buildExtensionRecordFromManifest and store it with writeExtensionRecord (deployBundled). Their
 *     hand-built copy stored no capabilities, network hosts or host fields and kept secret defaults in
 *     plain text. A reinstall now keeps an installed copy's status instead of reporting `active`, and a
 *     manifest whose name differs from its folder is refused 400 NAME_MISMATCH.
 *   v1.4.0 -- 2026-10-05 -- The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.3.0 -- 2026-09-26 -- The bundled install and the reinstall keep the version they deploy
 *     (services/component-versions.ts), and the reinstall refuses other code under a version already
 *     kept with 409 VERSION_EXISTS before it writes (secaudit 2026-09, A6-7).
 *   v1.2.0 -- 2026-09-06 -- Review item 4.6: a schedule that fails to register reaches the answer.
 *     The route used to warn and report status: active with no jobs registered.
 *   v1.1.0 — 2026-08-16 — Bundled install registers its schedules through
 *     services/extension-schedules.ts. Its own copy produced a second id shape (`ext.name.id`) for
 *     the same schedule, left out the `ownerScope` the executor needs, and picked the jobs up by
 *     restarting the whole scheduler — which re-ran every @activate job on the node.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { Router, type Request } from 'express';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import type { AimeatConfig } from '../../config.js';
import type { Storage, ExtensionRecord } from '../../storage/interface.js';
import type { Scheduler } from '../../services/scheduler.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { emitChange } from '../../services/event-bus.js';
import { buildExtensionRecordFromManifest } from '../../services/extension/manifest.js';
import { writeExtensionRecord, activateExtension } from '../../services/extension/lifecycle.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { operatorTrail } from './operator-trail.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Resolve the bundled extensions directory.
 * In dev:  src/routes/../../docs/extensions  (repo root)
 * In dist: dist/src/routes/../../../docs/extensions
 */
/**
 * A route-supplied path segment (an extension name or an action id) that is safe to join into a
 * filesystem path. Even on operator-only routes, an unvalidated `:name`/`:actionId` joined into a
 * path is directory traversal — a crafted `../../…` reads or WRITES outside docs/extensions/ (CodeQL
 * js/path-injection, AI-triage 2026-08-23). Extension names and action ids are lowercase identifiers,
 * so a plain-segment allowlist (no separators, no `..`) is both sufficient and the natural shape.
 */
function isSafeSegment(s: unknown): s is string {
  return typeof s === 'string' && /^[a-z0-9][a-z0-9._-]*$/.test(s) && !s.includes('..');
}

/**
 * The absolute path of `segments` under the bundled extensions directory, or null when a segment is
 * not a plain name or the resolved path leaves the directory. Every filesystem call in this file
 * that takes a route value goes through it: the segment allowlist alone was the whole check before,
 * and CodeQL (js/path-injection, 22 alerts on 2026-11-13) does not follow a type-guard function as a
 * path check, while it does follow the resolve-and-prefix test below. Both checks stay.
 */
function extensionsPath(...segments: string[]): string | null {
  if (!segments.every(isSafeSegment)) return null;
  const root = resolve(getBundledExtensionsDir());
  const full = resolve(root, ...segments);
  if (!full.startsWith(root + sep)) return null;
  return full;
}

function getBundledExtensionsDir(): string {
  // Same shape as msm.ts: the source lives at the REPO root, outside this package, so the build
  // copies it into dist/docs (scripts/copy-dist-assets.mjs) and the second candidate is the one a
  // packaged node hits. The labels below were the wrong way round, which is worth naming: an npm
  // install DOES have a `<pkg>/docs` (files ships two entries into it), so the first candidate
  // looks plausible while missing, and the whole thing degrades to an empty list.
  const candidates = [
    join(__dirname, '..', '..', '..', '..', 'docs', 'extensions'),   // dev: src/routes/admin → the repo root
    join(__dirname, '..', '..', '..', 'docs', 'extensions'),          // built + npm: dist/src/routes/admin → dist/docs
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return candidates[0]; // fallback
}

interface BundledExtensionInfo {
  name: string;
  version: string;
  description: string;
  author: string;
  actionsCount: number;
  actions: { id: string; method: string }[];
  instancesSupported: boolean;
  requiredApis: string[];
}

function readBundledExtensions(): BundledExtensionInfo[] {
  const dir = getBundledExtensionsDir();
  if (!existsSync(dir)) return [];

  const results: BundledExtensionInfo[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name);
  } catch (err) {
    logger.warn('admin-extensions: suppressed failure, continuing', { error: String(err) });
    return [];
  }

  for (const entry of entries) {
    const yamlPath = join(dir, entry, 'extension.yaml');
    if (!existsSync(yamlPath)) continue;

    try {
      const manifest = parseYaml(readFileSync(yamlPath, 'utf-8')) as Record<string, unknown>;
      const metadata = manifest.metadata as Record<string, unknown> | undefined;
      if (!metadata?.name) continue;

      const actions = manifest.actions as Array<Record<string, unknown>> | undefined;
      const instances = manifest.instances as Record<string, unknown> | undefined;

      const actionList = Array.isArray(actions)
        ? actions.map(a => ({ id: a.id as string, method: (a.method as string) || 'POST' }))
        : [];

      results.push({
        name: metadata.name as string,
        version: (metadata.version as string) || '1.0.0',
        description: (metadata.description as string) || '',
        author: (metadata.author as string) || 'aimeat-core',
        actionsCount: actionList.length,
        actions: actionList,
        instancesSupported: !!(instances?.supported),
        requiredApis: Array.isArray(manifest.required_apis) ? manifest.required_apis as string[] : [],
      });
    } catch {
      logger.warn(`Failed to parse bundled extension: ${entry}`);
    }
  }

  return results;
}

function readBundledExtensionFull(name: string): { manifest: string; scripts: Record<string, string> } | null {
  // Defense in depth: never join an unvalidated name into a path.
  const extDir = extensionsPath(name);
  const yamlPath = extensionsPath(name, 'extension.yaml');
  if (!extDir || !yamlPath || !existsSync(yamlPath)) return null;

  const manifestYaml = readFileSync(yamlPath, 'utf-8');

  // Parse to find action scripts
  const manifest = parseYaml(manifestYaml) as Record<string, unknown>;
  const actions = manifest.actions as Array<Record<string, unknown>> | undefined;

  const scripts: Record<string, string> = {};
  if (Array.isArray(actions)) {
    for (const action of actions) {
      const scriptPath = action.script as string | undefined;
      if (!scriptPath) continue;
      // The script path comes from the on-disk manifest; contain it to extDir so a `../` in a
      // hand-edited manifest cannot read outside the extension's own directory.
      const fullPath = resolve(extDir, scriptPath);
      if (!fullPath.startsWith(extDir + sep)) continue;
      if (existsSync(fullPath)) {
        scripts[scriptPath] = readFileSync(fullPath, 'utf-8');
      }
    }
  }

  return { manifest: manifestYaml, scripts };
}

type Deployed =
  | { ok: true; record: ExtensionRecord; schedulesNotRegistered?: string }
  | { ok: false; status: number; code: string; message: string };

export function adminExtensionsRouter(config: AimeatConfig, storage: Storage, scheduler?: Scheduler): Router {
  const router = Router();
  const trail = operatorTrail(config, storage);

  /**
   * Deploy a bundled extension from disk the way every other install path deploys one: the shared
   * manifest builder (capabilities, network hosts and host fields, workspace and provider
   * declarations, secret fields, validation) and the shared write path (install ceilings, secret
   * encryption, kept versions, the managed-package refusal, an in-place update that keeps lifecycle,
   * memory, instances, stored secrets and host field values). A fresh install is then switched on,
   * as a bundled extension always was.
   *
   * WHY. Until 2026-10-09 both operator routes built the record by hand. That copy never stored the
   * manifest's `capabilities`, `network.hosts` or `network.host_fields`, so an extension deployed
   * from disk could reach any public address and had its capabilities guessed from its code, and it
   * stored a secret default in plain text.
   */
  async function deployBundled(
    req: Request, name: string, bundled: { manifest: string; scripts: Record<string, string> }, existing: ExtensionRecord | null,
  ): Promise<Deployed> {
    const owner = req.auth!.owner as string;
    // The resolved identity, as the version snapshot and the schedule jobs record their actor.
    const actor = resolveIdentity(req.auth!, config.nodeId);
    const built = buildExtensionRecordFromManifest(bundled.manifest, bundled.scripts, config, owner, new Date().toISOString(), true);
    if (!built.ok) return { ok: false, status: built.status, code: built.code, message: built.message };
    if (built.record.name !== name) {
      return { ok: false, status: 400, code: 'NAME_MISMATCH', message: `The manifest in folder "${name}" names the extension "${built.record.name}". The two must be the same.` };
    }
    const written = await writeExtensionRecord({ storage, config, scheduler }, built.record, {
      existing, ownerName: owner, actor, isOperator: true,
    });
    if (!written.ok) return { ok: false, status: written.status, code: written.code, message: written.message };
    if (written.action !== 'installed') return { ok: true, record: written.record };
    // A SCHEDULE THAT FAILS TO REGISTER REACHES THE ANSWER (review item 4.6, 2026-09-06): the route
    // once reported `status: active` while nothing it declared on a schedule would run.
    try {
      const active = await activateExtension({ storage, config, scheduler }, written.record, actor);
      return { ok: true, record: active ?? written.record };
    } catch (err) {
      const reason = (err as Error).message;
      logger.error(`Failed to register schedules for ${name}`, { error: reason });
      return {
        ok: true, record: (await storage.getExtension(name)) ?? written.record,
        schedulesNotRegistered: `The extension is installed, but its scheduled jobs could not be registered: ${reason}. `
          + 'Nothing it declares on a schedule will run until that is fixed.',
      };
    }
  }

  // ── GET /v1/admin/extensions/available — List bundled extensions ──
  router.get('/v1/admin/extensions/available', requireAuth(), requireOperator(storage), async (_req, res) => {
    try {
      const bundled = readBundledExtensions();

      // Check which are already installed
      // Names and status only: lean (security review portion 27, C5).
      const installed = await storage.listExtensions({ lean: true });
      const installedNames = new Set(installed.map(e => e.name));

      const available = bundled.map(ext => ({
        ...ext,
        installed: installedNames.has(ext.name),
        status: installedNames.has(ext.name)
          ? installed.find(e => e.name === ext.name)?.status || 'unknown'
          : 'not_installed',
      }));

      res.json(success(config.nodeId, { extensions: available, total: available.length }));
    } catch (err) {
      logger.error('Failed to list available extensions', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to list available extensions'));
    }
  });

  // ── POST /v1/admin/extensions/available/:name/install — One-click install bundled extension ──
  router.post('/v1/admin/extensions/available/:name/install', requireAuth(), requireOperator(storage), async (req, res) => {
    try {
      const name = req.params.name as string;
      if (!isSafeSegment(name)) { res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Invalid extension name')); return; }

      // Check if already installed
      const existingExt = await storage.getExtension(name);
      if (existingExt) {
        res.status(409).json(error(config.nodeId, 'ALREADY_EXISTS', `Extension "${name}" is already installed`));
        return;
      }

      // Read bundled extension
      const bundled = readBundledExtensionFull(name);
      if (!bundled) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Bundled extension "${name}" not found`));
        return;
      }

      const deployed = await deployBundled(req, name, bundled, null);
      if (!deployed.ok) { res.status(deployed.status).json(error(config.nodeId, deployed.code, deployed.message)); return; }
      const { record: created, schedulesNotRegistered } = deployed;

      trail.node(req.auth!, 'extension', 'install', { extension: created.name, version: created.version });

      res.status(201).json(success(config.nodeId, {
        extension: {
          name: created.name,
          version: created.version,
          description: created.description,
          status: created.status,
          actionsCount: created.actions.length,
        },
        ...(schedulesNotRegistered ? { schedules_not_registered: schedulesNotRegistered } : {}),
      }));
      emitChange('admin-extensions');
    } catch (err) {
      logger.error('Failed to install bundled extension', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to install bundled extension'));
    }
  });

  // ── POST /v1/admin/extensions/scaffold — Create extension files on disk ──
  router.post('/v1/admin/extensions/scaffold', requireAuth(), requireOperator(storage), async (req, res) => {
    try {
      const body = req.body as Record<string, unknown>;
      const name = body.name as string;
      const description = body.description as string || 'Custom extension';
      const multiInstance = body.multiInstance as boolean ?? true;
      const apis = (body.apis as string[]) ?? ['memory'];

      if (!name || typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(name)) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR',
          'name is required (3-64 chars, lowercase alphanumeric + hyphens)'));
        return;
      }

      const extDir = extensionsPath(name);
      const actionsDir = extensionsPath(name, 'actions');
      const yamlPath = extensionsPath(name, 'extension.yaml');
      const listPath = extensionsPath(name, 'actions', 'list.js');
      const createPath = extensionsPath(name, 'actions', 'create.js');
      if (!extDir || !actionsDir || !yamlPath || !listPath || !createPath) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Invalid extension name'));
        return;
      }
      if (existsSync(extDir)) {
        res.status(409).json(error(config.nodeId, 'ALREADY_EXISTS', `Extension directory "${name}" already exists`));
        return;
      }

      // Create directory structure
      const { mkdirSync, writeFileSync } = await import('node:fs');
      mkdirSync(actionsDir, { recursive: true });

      // Generate extension.yaml
      const apisYaml = apis.map(a => `  - ${a}`).join('\n');
      const instancesYaml = multiInstance ? `
instances:
  supported: true
  config_per_instance:
    type: object
    properties:
      visibility:
        type: string
        enum: [public, private]
        default: public` : '';

      const yaml = `extension: "1.0"

metadata:
  name: "${name}"
  version: "1.0.0"
  description: ${JSON.stringify(String(description))}
  author: "custom"

required_apis:
${apisYaml}
${instancesYaml}

actions:
  - id: list
    description: "List items"
    method: POST
    path: "/v1/ext/${name}/:instanceId/list"
    auth: required
    input:
      status:
        type: string
      offset:
        type: integer
      limit:
        type: integer
    output:
      items:
        type: array
      total:
        type: integer
    script: "actions/list.js"

  - id: create
    description: "Create an item"
    method: POST
    path: "/v1/ext/${name}/:instanceId/create"
    auth: required
    input:
      title:
        type: string
        required: true
      description:
        type: string
    output:
      id:
        type: string
      item:
        type: object
    script: "actions/create.js"
`;

      const listScript = `export default async function(ctx, input) {
  // ctx.memory   — get/set/search/delete key-value data
  // ctx.wallet   — consume morsels, check balance
  // ctx.caller   — { gaii, owner, roles }
  // ctx.config   — extension-wide config
  // ctx.instance — { id, config } (instance-specific)
  // ctx.log      — info/warn/error logging

  const results = await ctx.memory.search('item.');
  let items = results.map(r => r.value);

  // Filter by status
  const status = input.status || 'active';
  if (status !== 'all') {
    items = items.filter(i => i.status === status);
  }

  // Sort newest first
  items.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  // Paginate
  const total = items.length;
  const offset = input.offset || 0;
  const limit = Math.min(input.limit || 20, 100);
  items = items.slice(offset, offset + limit);

  return { items, total, offset, limit };
}
`;

      const createScript = `export default async function(ctx, input) {
  if (!input.title || typeof input.title !== 'string') {
    throw new Error('title is required');
  }

  const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  const item = {
    id,
    title: input.title,
    description: input.description || '',
    creator: ctx.caller.gaii,
    status: 'active',
    createdAt: new Date().toISOString(),
  };

  await ctx.memory.set('item.' + id, item);
  ctx.log.info('Item created', { id, creator: ctx.caller.gaii });

  return { id, item };
}
`;

      writeFileSync(yamlPath, yaml, 'utf-8');
      writeFileSync(listPath, listScript, 'utf-8');
      writeFileSync(createPath, createScript, 'utf-8');

      trail.node(req.auth!, 'extension', 'scaffold', { extension: name });

      res.status(201).json(success(config.nodeId, {
        name,
        directory: extDir,
        files: ['extension.yaml', 'actions/list.js', 'actions/create.js'],
      }));
      emitChange('admin-extensions');
    } catch (err) {
      logger.error('Failed to scaffold extension', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to scaffold extension'));
    }
  });

  // ── GET /v1/admin/extensions/available/:name/scripts/:actionId — Read action script from disk ──
  router.get('/v1/admin/extensions/available/:name/scripts/:actionId', requireAuth(), requireOperator(storage), async (req, res) => {
    try {
      const name = req.params.name as string;
      const actionId = req.params.actionId as string;
      const scriptPath = isSafeSegment(actionId) ? extensionsPath(name, 'actions', `${actionId}.js`) : null;
      if (!scriptPath) { res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Invalid extension name or action id')); return; }

      if (!existsSync(scriptPath)) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Script "${actionId}" not found for extension "${name}"`));
        return;
      }

      const content = readFileSync(scriptPath, 'utf-8');
      res.json(success(config.nodeId, { actionId, scriptContent: content }));
    } catch (err) {
      logger.error('Failed to read extension script', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to read extension script'));
    }
  });

  // ── PUT /v1/admin/extensions/available/:name/scripts/:actionId — Write action script to disk ──
  router.put('/v1/admin/extensions/available/:name/scripts/:actionId', requireAuth(), requireOperator(storage), async (req, res) => {
    try {
      const name = req.params.name as string;
      const actionId = req.params.actionId as string;
      const extDir = extensionsPath(name);
      const actionsDir = extensionsPath(name, 'actions');
      const scriptPath = isSafeSegment(actionId) ? extensionsPath(name, 'actions', `${actionId}.js`) : null;
      if (!extDir || !actionsDir || !scriptPath) { res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Invalid extension name or action id')); return; }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const scriptContent = body.scriptContent as string;

      if (!scriptContent || typeof scriptContent !== 'string') {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'scriptContent (string) is required'));
        return;
      }

      if (!existsSync(extDir)) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found on disk`));
        return;
      }

      if (!existsSync(actionsDir)) {
        const { mkdirSync } = await import('node:fs');
        mkdirSync(actionsDir, { recursive: true });
      }

      const { writeFileSync: wfs } = await import('node:fs');
      wfs(scriptPath, scriptContent, 'utf-8');

      trail.node(req.auth!, 'extension', 'script-write', { extension: name, script: actionId, characters: scriptContent.length });
      res.json(success(config.nodeId, { actionId, saved: true }));
      emitChange('admin-extensions');
    } catch (err) {
      logger.error('Failed to write extension script', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to write extension script'));
    }
  });

  // ── POST /v1/admin/extensions/available/:name/actions — Add new action to disk extension ──
  router.post('/v1/admin/extensions/available/:name/actions', requireAuth(), requireOperator(storage), async (req, res) => {
    try {
      const name = req.params.name as string;
      if (!isSafeSegment(name)) { res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Invalid extension name')); return; }
      const { id, method, description } = req.body as { id?: string; method?: string; description?: string };

      if (!id || typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id)) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'id is required (lowercase, hyphens, digits only)'));
        return;
      }

      const yamlPath = extensionsPath(name, 'extension.yaml');
      const actionsDir = extensionsPath(name, 'actions');
      const scriptPath = extensionsPath(name, 'actions', `${id}.js`);
      if (!yamlPath || !actionsDir || !scriptPath) { res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Invalid extension name or action id')); return; }

      if (!existsSync(yamlPath)) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found on disk`));
        return;
      }

      // Parse existing manifest
      const yamlContent = readFileSync(yamlPath, 'utf-8');
      const manifest = parseYaml(yamlContent) as Record<string, unknown>;
      const actions = (manifest.actions as Array<Record<string, unknown>>) || [];

      // Check for duplicate
      if (actions.some(a => a.id === id)) {
        res.status(409).json(error(config.nodeId, 'DUPLICATE', `Action "${id}" already exists`));
        return;
      }

      const actionMethod = (method || 'POST').toUpperCase();
      const instancesSupported = !!(manifest.instances as Record<string, unknown>)?.supported;
      const pathPrefix = instancesSupported
        ? `/v1/ext/${name}/:instanceId/${id}`
        : `/v1/ext/${name}/${id}`;

      // Add action to manifest
      const newAction: Record<string, unknown> = {
        id,
        description: description || `Action: ${id}`,
        method: actionMethod,
        path: pathPrefix,
        auth: 'required',
        input: {},
        output: {},
        script: `actions/${id}.js`,
      };
      actions.push(newAction);
      manifest.actions = actions;

      // Write updated YAML
      const { stringify: yamlStringify } = await import('yaml');
      const { writeFileSync: wfs, mkdirSync } = await import('node:fs');
      wfs(yamlPath, yamlStringify(manifest, { lineWidth: 120 }), 'utf-8');

      // Create script file with template
      if (!existsSync(actionsDir)) mkdirSync(actionsDir, { recursive: true });

      const scriptTemplate = `// Action: ${id}
// Method: ${actionMethod}
// Extension: ${name}

const { input, memory, caller, instance, log } = ctx;

log('${id} called by ' + caller.gaii);

// TODO: implement action logic

return { ok: true };
`;
      wfs(scriptPath, scriptTemplate, 'utf-8');

      trail.node(req.auth!, 'extension', 'action-add', { extension: name, action: id });
      res.json(success(config.nodeId, { id, method: actionMethod, created: true }));
      emitChange('admin-extensions');
    } catch (err) {
      logger.error('Failed to add action', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to add action'));
    }
  });

  // ── POST /v1/admin/extensions/available/:name/reinstall — Reinstall from disk (update) ──
  router.post('/v1/admin/extensions/available/:name/reinstall', requireAuth(), requireOperator(storage), async (req, res) => {
    try {
      const name = req.params.name as string;
      if (!isSafeSegment(name)) { res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Invalid extension name')); return; }

      // Read updated files from disk
      const bundled = readBundledExtensionFull(name);
      if (!bundled) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found on disk`));
        return;
      }

      // An update in place keeps the installed copy's lifecycle, ext: memory, instances, stored
      // secrets and host field values; a kept version is immutable, so other code under a version
      // already kept is refused with 409 VERSION_EXISTS before anything is written.
      const existingExt = await storage.getExtension(name);
      const deployed = await deployBundled(req, name, bundled, existingExt);
      if (!deployed.ok) { res.status(deployed.status).json(error(config.nodeId, deployed.code, deployed.message)); return; }
      const { record } = deployed;
      // The person who installed it reads on their account feed that its code was replaced. An extension of
      // the operator's own account, or of no account on this node, is an act on the node.
      const installer = existingExt?.installedBy;
      if (installer && installer !== req.auth!.owner && await storage.getOwner(installer)) {
        await trail.account(req.auth!, installer, { area: 'extension', action: 'reinstall', subject: name, data: { version: record.version } });
      } else {
        trail.node(req.auth!, 'extension', existingExt ? 'reinstall' : 'install', { extension: name, version: record.version });
      }

      res.json(success(config.nodeId, {
        extension: { name, version: record.version, status: record.status, actionsCount: record.actions.length },
        reinstalled: !!existingExt,
        ...(deployed.schedulesNotRegistered ? { schedules_not_registered: deployed.schedulesNotRegistered } : {}),
      }));
      emitChange('admin-extensions');
    } catch (err) {
      logger.error('Failed to reinstall extension', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to reinstall extension'));
    }
  });

  return router;
}
