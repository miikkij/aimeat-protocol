/**
 * @file src/routes/admin/prompts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operator-only routes for managing DB-backed system prompts: list/get, update
 *   (with content-size + locale-override validation and versioning), reset to factory defaults
 *   (single / group / all), and version history browse + restore.
 *
 * @structure
 *   - adminPromptsRouter(config, storage): mounts /v1/admin/prompts* endpoints (all requireOperator(storage))
 *   - reset-group / reset-all: re-seed prompts from PROMPT_SEEDS / seedSystemPrompts
 *   - PATCH :id: validates 64 KB content + ≤10 locale overrides, bumps version via stableStringify diff
 *   - versions + restore: append version records, prune to 50
 *
 * @version-history
 *   2026-12-26 — A query parameter given twice answers 400 with its name (security review, decision U3-9).
 *   v1.3.0 — 2026-12-23 — A change, a reset and a restore store the principal that did it (an agent's own
 *     address when an agent did it) and write the operator's usage line; reset-all, which deletes every
 *     stored version, writes that line too (security review portion 45, F-ce81faa3cd).
 *   v1.2.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.1.0 — 2026-09-12 — Every row carries `source_kind` and `differs_from_default`, read from
 *     prompt-ownership.ts (the rule the seeder follows), because the page cannot work either out
 *     and the version number answers neither. The group reset also reports what else it did:
 *     `switchedOn` and `localesDropped`, both of which used to be discovered afterwards.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { singleQuery } from '../../middleware/single-query.js';
import { stableStringify } from '../../utils/stable-json.js';
import { PROMPT_SEEDS } from '../../services/prompt-defaults/prompt-defaults.js';
import { seedSystemPrompts } from '../../services/prompts/seeder.js';
import { promptSourceKind, promptDiffersFromDefault } from '../../services/prompts/ownership.js';
import type { SystemPromptRecord } from '../../storage/interface.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { operatorTrail } from './operator-trail.js';

export function adminPromptsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const trail = operatorTrail(config, storage);

  /**
   * The two facts the page cannot work out for itself, on every row it is handed.
   *
   * `source_kind` is what an update does to this prompt, and `differs_from_default` is whether the
   * stored text is the operator's own. The version number answers NEITHER: taking the current
   * version raises it too, so an untouched prompt can read v3. Both come from the same module the
   * seeder reads, so the page and the boot cannot disagree about who owns a prompt.
   */
  const withOwnership = (p: SystemPromptRecord) => ({
    ...p,
    source_kind: promptSourceKind(p.id, p.group),
    differs_from_default: promptDiffersFromDefault(p),
  });

  // POST /v1/admin/prompts/reset-group/:group — reset all prompts in a group to factory defaults
  router.post('/v1/admin/prompts/reset-group/:group', requireAuth(), requireOperator(storage), async (req, res) => {
    const group = req.params['group'] as string;
    const seeds = PROMPT_SEEDS.filter(s => s.group === group);
    if (seeds.length === 0) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No factory defaults for group "${group}"`));
      return;
    }
    const now = new Date().toISOString();
    const actor = resolveIdentity(req.auth!, config.nodeId);
    let resetCount = 0;
    // Two things this does besides replacing the text, and the page says both out loud before it
    // runs: a prompt the operator had switched off comes back on, and the language overrides go
    // with the English. Counted here so the answer can name them rather than leave them to be
    // discovered.
    let switchedOn = 0;
    let localesDropped = 0;
    for (const seed of seeds) {
      const existing = await storage.getSystemPrompt(seed.id);
      if (existing && existing.active === false) switchedOn++;
      if (existing && Object.values(existing.locales ?? {}).some(v => typeof v === 'string' && v.length > 0)) localesDropped++;
      const newVersion = existing ? existing.version + 1 : 1;
      await storage.upsertSystemPrompt({
        id: seed.id, group: seed.group, name: seed.name, description: seed.description,
        content: seed.content, active: true, variables: seed.variables, usedIn: seed.usedIn,
        version: newVersion, updatedAt: now, updatedBy: actor,
      });
      await storage.createSystemPromptVersion({
        promptId: seed.id, version: newVersion, content: seed.content,
        changedBy: actor, changedAt: now, changeNote: `Reset group "${group}" to factory defaults`,
      });
      resetCount++;
    }
    trail.node(req.auth!, 'prompt', 'reset-group', { group, prompts: resetCount });
    const prompts = await storage.listSystemPrompts({ group });
    res.json(success(config.nodeId, {
      prompts: prompts.map(withOwnership), resetCount, group, switchedOn, localesDropped,
    }));
  });

  // POST /v1/admin/prompts/reset-all — reset ALL prompts to factory defaults, clear version histories
  router.post('/v1/admin/prompts/reset-all', requireAuth(), requireOperator(storage), async (req, res) => {
    await storage.deleteAllSystemPrompts();
    await seedSystemPrompts(storage);
    const prompts = await storage.listSystemPrompts();
    // The reset deletes every stored version, so this line is the one record of who did it (F-ce81faa3cd).
    trail.node(req.auth!, 'prompt', 'reset-all', { prompts: prompts.length });
    res.json(success(config.nodeId, { prompts: prompts.map(withOwnership), resetCount: prompts.length }));
  });

  // GET /v1/admin/prompts — list all prompts
  router.get('/v1/admin/prompts', requireAuth(), requireOperator(storage), singleQuery(config.nodeId, 'group'), async (req, res) => {
    const group = req.query.group as string | undefined;
    const prompts = await storage.listSystemPrompts(group ? { group } : undefined);
    res.json(success(config.nodeId, { prompts: prompts.map(withOwnership) }));
  });

  // GET /v1/admin/prompts/:id — get single prompt
  router.get('/v1/admin/prompts/:id', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;
    const prompt = await storage.getSystemPrompt(id);
    if (!prompt) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Prompt not found'));
    res.json(success(config.nodeId, { prompt: withOwnership(prompt) }));
  });

  // PATCH /v1/admin/prompts/:id — update prompt
  router.patch('/v1/admin/prompts/:id', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;
    const existing = await storage.getSystemPrompt(id);
    if (!existing) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Prompt not found'));

    const { content, locales, active, changeNote } = req.body;

    // Validate content size (64 KB max)
    if (content !== undefined && Buffer.byteLength(content, 'utf8') > 65536) {
      return res.status(400).json(error(config.nodeId, 'CONTENT_TOO_LARGE', 'Prompt content must be under 64 KB'));
    }
    // Validate and sanitize locale overrides
    if (locales !== undefined) {
      // Strip empty keys and empty-string values (spec: empty override = absent)
      for (const lk of Object.keys(locales)) {
        if (!lk || (typeof locales[lk] === 'string' && locales[lk].length === 0)) {
          delete locales[lk];
        }
      }
      const localeKeys = Object.keys(locales);
      if (localeKeys.length > 10) {
        return res.status(400).json(error(config.nodeId, 'TOO_MANY_LOCALES', 'Maximum 10 locale overrides allowed'));
      }
      for (const lk of localeKeys) {
        if (typeof locales[lk] === 'string' && Buffer.byteLength(locales[lk], 'utf8') > 65536) {
          return res.status(400).json(error(config.nodeId, 'CONTENT_TOO_LARGE', `Locale "${lk}" content must be under 64 KB`));
        }
      }
    }

    // stableStringify: locales is a Json field; Postgres jsonb doesn't preserve key
    // order, so a naive stringify would falsely bump the version on an identical re-save.
    const contentChanged = (content !== undefined && content !== existing.content) ||
                           (locales !== undefined && stableStringify(locales) !== stableStringify(existing.locales));

    const now = new Date().toISOString();
    const actor = resolveIdentity(req.auth!, config.nodeId);
    const newVersion = contentChanged ? existing.version + 1 : existing.version;

    const updated = await storage.upsertSystemPrompt({
      ...existing,
      ...(content !== undefined && { content }),
      ...(locales !== undefined && { locales }),
      ...(active !== undefined && { active }),
      version: newVersion,
      updatedAt: now,
      updatedBy: actor,
    });

    if (contentChanged) {
      await storage.createSystemPromptVersion({
        promptId: id,
        version: newVersion,
        content: updated.content,
        locales: updated.locales,
        changedBy: actor,
        changedAt: now,
        changeNote: changeNote as string | undefined,
      });
      await storage.pruneSystemPromptVersions(id, 50);
    }
    trail.node(req.auth!, 'prompt', 'edit', { prompt: id, version: newVersion, active: updated.active ? 'yes' : 'no' });

    res.json(success(config.nodeId, { prompt: withOwnership(updated) }));
  });

  // POST /v1/admin/prompts/:id/reset — reset to factory default
  router.post('/v1/admin/prompts/:id/reset', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;
    const existing = await storage.getSystemPrompt(id);
    if (!existing) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Prompt not found'));

    const seed = PROMPT_SEEDS.find(s => s.id === id);
    if (!seed) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No factory default for this prompt'));

    const now = new Date().toISOString();
    const actor = resolveIdentity(req.auth!, config.nodeId);
    const newVersion = existing.version + 1;

    const updated = await storage.upsertSystemPrompt({
      ...existing,
      content: seed.content,
      locales: undefined,
      version: newVersion,
      updatedAt: now,
      updatedBy: actor,
    });

    await storage.createSystemPromptVersion({
      promptId: id,
      version: newVersion,
      content: seed.content,
      changedBy: actor,
      changedAt: now,
      changeNote: 'Reset to factory default',
    });
    await storage.pruneSystemPromptVersions(id, 50);
    trail.node(req.auth!, 'prompt', 'reset', { prompt: id, version: newVersion });

    res.json(success(config.nodeId, { prompt: withOwnership(updated) }));
  });

  // GET /v1/admin/prompts/:id/versions — version history
  router.get('/v1/admin/prompts/:id/versions', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;
    const prompt = await storage.getSystemPrompt(id);
    if (!prompt) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Prompt not found'));
    const versions = await storage.getSystemPromptVersions(id);
    res.json(success(config.nodeId, { versions }));
  });

  // GET /v1/admin/prompts/:id/versions/:version — specific version
  router.get('/v1/admin/prompts/:id/versions/:version', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;
    const version = parseInt(req.params.version as string, 10);
    const record = await storage.getSystemPromptVersion(id, version);
    if (!record) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Version not found'));
    res.json(success(config.nodeId, { version: record }));
  });

  // POST /v1/admin/prompts/:id/versions/:version/restore — restore version
  router.post('/v1/admin/prompts/:id/versions/:version/restore', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;
    const version = parseInt(req.params.version as string, 10);
    const existing = await storage.getSystemPrompt(id);
    if (!existing) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Prompt not found'));
    const oldVersion = await storage.getSystemPromptVersion(id, version);
    if (!oldVersion) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Version not found'));

    const now = new Date().toISOString();
    const actor = resolveIdentity(req.auth!, config.nodeId);
    const newVersion = existing.version + 1;

    const updated = await storage.upsertSystemPrompt({
      ...existing,
      content: oldVersion.content,
      locales: oldVersion.locales,
      version: newVersion,
      updatedAt: now,
      updatedBy: actor,
    });

    await storage.createSystemPromptVersion({
      promptId: id,
      version: newVersion,
      content: oldVersion.content,
      locales: oldVersion.locales,
      changedBy: actor,
      changedAt: now,
      changeNote: `Restored from version ${version}`,
    });
    await storage.pruneSystemPromptVersions(id, 50);
    trail.node(req.auth!, 'prompt', 'restore', { prompt: id, version: newVersion, restored: version });

    res.json(success(config.nodeId, { prompt: withOwnership(updated) }));
  });

  return router;
}
