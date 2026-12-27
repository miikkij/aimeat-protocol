/**
 * @file src/routes/extensions/instances.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Extension instance REST routes — create, list, get, update (PATCH), delete, and
 *   public per-instance translations. Extracted from src/routes/extensions.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-27 — A closed account's extension answers as a missing one (services/extension/withheld.ts;
 *     consumer accounts phase 5).
 *   2026-12-26 — A new instance stores its creator as the full identity (alice@node-id). It was the bare account
 *     name for an owner session; those rows are read, exported and erased as before.
 *   2026-12-25 — A new instance is stored only while the account that makes it stands, 410 ACCOUNT_GONE
 *     (services/account/late-write.ts; security review portion 60).
 *   2026-12-17 — The installer's routes read a bare `:name` the manager's way (the caller's own
 *     `<owner>/<name>` first), as every other manage route does; it was read the caller's way, so an
 *     owner was refused on her own extension when another account held the bare name (security
 *     review portion 27, C2). PATCH writes on the row it read (updateExtensionInstanceIf) and merges
 *     again onto a row that moved, so a concurrent secret rotation is kept; after three moves it
 *     answers 409 CONFLICT and writes nothing (F-bde5fb14b1). The instance GET's comment says what it
 *     hides: the config, never the instance's existence, which is a public address (remark 7).
 *   2026-10-25 — `:name` is read through services/component-address.ts (`<owner>/<name>`, the alias of a
 *     bare record, a bare name read for the caller); the translations door reads no caller's own
 *     (owner namespaces wish, secaudit2026oct22).
 *   v1.3.0 — 2026-10-25 — POST /v1/extensions/:name/instances answers 409 LIMIT_EXCEEDED past the operator
 *     setting extensions.max_instances (no limit by default), naming the setting (secaudit2026oct22, lead 750).
 *   v1.2.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): ext:invoke on GET /v1/extensions/:name/instances, GET /v1/extensions/:name/instances/:instanceId. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.1.0 — 2026-10-09 — Instance secrets are encrypted bound to their extension, instance and field
 *     (SecretBinding; secrets audit 2026-10-09, 1.1).
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/extensions.ts (max-file-lines)
 *   v1.1.0 — 2026-08-10 — Instance config is stripped of client-supplied ciphertext before the
 *                         merge with stored secrets.
 *   v1.2.0 — 2026-10-05 — The write routes ask mayManageInstalledExt and the read routes ask isOperatorCaller once per request, so the operator's agent holding operator:admin passes as on MCP, and an operator's write in another person's extension writes the operator trail (secaudit 2026-10, C2).
 */
import { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, ExtensionInstanceRecord } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { emitChange } from '../../services/event-bus.js';
import { logger } from '../../utils/logger.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { getEncryptionKey } from '../../services/encryption.js';
import {
  getInstanceSecretKeys, encryptSecretFields, maskSecretFields, preserveMaskedSecrets, stripClientEncryptedValues,
} from '../../services/extension-record/secrets.js';
import { accountsNow, AccountGoneError } from '../../services/account/late-write.js';
import { mayManageInstalledExt } from './permissions.js';
import { canSeeExtensionInstanceAs } from '../../services/extension-access/manage.js';
import { findExtension } from '../../services/component-address/address.js';
import { extensionKnownTo } from '../../services/extension/withheld.js';
import { isOperatorCaller } from '../../services/operator/override.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';

export function registerExtensionInstanceRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  // ── POST /v1/extensions/:name/instances — Create instance ──────────
  router.post('/v1/extensions/:name/instances', requireAuth(), requireScope('ext:write'), async (req, res) => {
    try {
      const accounts = await accountsNow(storage, req.auth!.owner);
      const ext = await extensionKnownTo(storage, await findExtension(storage, req.params.name as string, req.auth?.owner, 'manage'), req.auth);
      const name = ext?.name ?? (req.params.name as string);
      if (!ext) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found`));
        return;
      }

      // Allow operator always; the original owner (or one of their agents
      // carrying ext:write) only on their own installed extensions.
      if (!(await mayManageInstalledExt(req, config, storage, ext.installedBy, { action: 'create-instance', subject: name }))) {
        res.status(403).json(error(config.nodeId, 'INSUFFICIENT_ROLE', 'Not authorized'));
        return;
      }

      if (ext.status !== 'active') {
        res.status(409).json(error(config.nodeId, 'EXTENSION_INACTIVE', `Extension "${name}" is not active`));
        return;
      }
      if (!ext.instances?.supported) {
        res.status(400).json(error(config.nodeId, 'INSTANCES_NOT_SUPPORTED',
          `"${name}" can only run as a single copy. Use the one that is already installed.`));
        return;
      }

      const { id, config: instanceConfig } = req.body as { id?: string; config?: Record<string, unknown> };

      if (!id || typeof id !== 'string') {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'id is required'));
        return;
      }
      if (!/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(id)) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
          'id must be 3-64 chars, lowercase alphanumeric and hyphens, must start and end with alphanumeric'));
        return;
      }
      if (instanceConfig !== undefined && (typeof instanceConfig !== 'object' || instanceConfig === null || Array.isArray(instanceConfig))) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'config must be an object'));
        return;
      }

      const existing = await storage.getExtensionInstance(name, id);
      if (existing) {
        res.status(409).json(error(config.nodeId, 'ALREADY_EXISTS',
          `Instance "${id}" already exists for extension "${name}"`));
        return;
      }
      // The operator's count per extension (extensions.max_instances, 0 is no limit). Each copy is
      // a memory namespace of its own, so the count bounds what one install can multiply (lead 750).
      const maxInstances = config.extensionMaxInstances ?? 0;
      if (maxInstances > 0 && (await storage.listExtensionInstances(name)).length >= maxInstances) {
        // The sentence names the setting as the Config tab labels it; its path is in `details`.
        res.status(409).json(error(config.nodeId, 'LIMIT_EXCEEDED',
          `"${name}" already has ${maxInstances} copies, the most this server allows. Remove one you no longer use, or ask the operator to raise "Copies per extension".`,
          undefined, { setting: 'extensions.max_instances', limit: maxInstances }));
        return;
      }

      // Encrypt any per-instance `type: 'secret'` config values (bring-your-own-key per tenant).
      const instSecretKeys = getInstanceSecretKeys(ext);
      // A submitted value already wearing the { encrypted } shape is dropped: only the node mints
      // those, and encryptSecretFields would store an outside one verbatim and later decrypt it
      // with the node key straight into the sandbox.
      const { config: cleanInstanceConfig } = stripClientEncryptedValues(instanceConfig ?? {});
      const encInstConfig = encryptSecretFields(cleanInstanceConfig ?? {}, instSecretKeys, getEncryptionKey(config), { extension: name, instance: id });
      if (encInstConfig === null) {
        res.status(503).json(error(config.nodeId, 'ENCRYPTION_NOT_CONFIGURED',
          'Encryption key not configured. Set AIMEAT_ENCRYPTION_KEY to store secret instance config.'));
        return;
      }

      const now = new Date().toISOString();
      const record: ExtensionInstanceRecord = {
        id,
        extensionName: name,
        config: encInstConfig,
        status: 'active',
        createdBy: resolveIdentity(req.auth!, config.nodeId),
        createdAt: now,
        updatedAt: now,
      };

      const created = await accounts.write(() => storage.createExtensionInstance(record));
      logger.info(`Extension instance created: ${name}/${id}`, { by: req.auth!.sub });

      res.status(201).json(success(config.nodeId, {
        instance: { ...created, config: maskSecretFields(created.config, instSecretKeys) },
      }, [
        { description: 'List instances', method: 'GET', url: `/v1/extensions/${name}/instances` },
        { description: 'Execute action on instance', method: 'POST', url: `/v1/ext/${name}/${id}/<actionId>` },
      ]));
      emitChange('extensions');
    } catch (err) {
      if (err instanceof AccountGoneError) throw err;
      logger.error('Failed to create extension instance', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to create extension instance'));
    }
  });

  // ── GET /v1/extensions/:name/instances — List instances ───────────
  router.get('/v1/extensions/:name/instances', requireAuth(), requireRestScope('ext:invoke', { orScope: 'ext:write' }), async (req, res) => {
    try {
      const ext = await extensionKnownTo(storage, await findExtension(storage, req.params.name as string, req.auth?.owner, 'manage'), req.auth);
      const name = ext?.name ?? (req.params.name as string);
      if (!ext) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found`));
        return;
      }

      // FILTERED, not refused. One extension can carry instances belonging to several owners, so
      // the answer to "list the instances" is "the ones that are yours" rather than 403 — an owner
      // with no instance of a shared extension gets an empty list, which is the truth. Until
      // 2026-09-04 this returned everyone's, including another owner's name in createdBy.
      // The operator check is asked once, before the filter, not once per instance.
      const isOperator = await isOperatorCaller(storage, req.auth);
      const mine = (await storage.listExtensionInstances(name))
        .filter(i => canSeeExtensionInstanceAs(req.auth!, i.createdBy, isOperator));
      const instSecretKeys = getInstanceSecretKeys(ext);
      res.json(success(config.nodeId, {
        instances: mine.map(i => ({ ...i, config: maskSecretFields(i.config, instSecretKeys) })),
        total: mine.length,
      }, [
        { description: 'Create instance', method: 'POST', url: `/v1/extensions/${name}/instances` },
        { description: 'View extension', method: 'GET', url: `/v1/extensions/${name}` },
      ]));
    } catch (err) {
      logger.error('Failed to list extension instances', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to list extension instances'));
    }
  });

  // ── GET /v1/extensions/:name/instances/:instanceId — Get instance detail ──
  router.get('/v1/extensions/:name/instances/:instanceId', requireAuth(), requireRestScope('ext:invoke', { orScope: 'ext:write' }), async (req, res) => {
    try {
      const instanceId = req.params.instanceId as string;
      const ext = await extensionKnownTo(storage, await findExtension(storage, req.params.name as string, req.auth?.owner, 'manage'), req.auth);
      const name = ext?.name ?? (req.params.name as string);
      if (!ext) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found`));
        return;
      }

      const instance = await storage.getExtensionInstance(name, instanceId);
      // 404 for "not there" and 404 for "not yours", the same answer: what this route keeps private
      // is the instance's config, which only its creator and the operator read here. The instance's
      // EXISTENCE is not private: an instance id is a public address, which POST
      // /v1/ext/:extName/:instanceId/:actionId runs for any caller of a public action and the
      // translations route below answers without a sign-in, so the same 404 hides the config and
      // nothing else (coherence review remark 7). The write routes below say 403 because the caller
      // already had to name a row they could see. Open until 2026-09-04, when requireAuth() was the
      // whole gate here.
      if (!instance || !canSeeExtensionInstanceAs(req.auth!, instance.createdBy, await isOperatorCaller(storage, req.auth))) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND',
          `Instance "${instanceId}" not found for extension "${name}"`));
        return;
      }

      res.json(success(config.nodeId, {
        instance: { ...instance, config: maskSecretFields(instance.config, getInstanceSecretKeys(ext)) },
      }, [
        { description: 'Update instance', method: 'PATCH', url: `/v1/extensions/${name}/instances/${instanceId}` },
        { description: 'Delete instance', method: 'DELETE', url: `/v1/extensions/${name}/instances/${instanceId}` },
        { description: 'Execute action on instance', method: 'POST', url: `/v1/ext/${name}/${instanceId}/<actionId>` },
      ]));
    } catch (err) {
      logger.error('Failed to get extension instance', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to get extension instance'));
    }
  });

  // ── PATCH /v1/extensions/:name/instances/:instanceId — Update instance ──
  router.patch('/v1/extensions/:name/instances/:instanceId', requireAuth(), requireScope('ext:write'), async (req, res) => {
    try {
      const instanceId = req.params.instanceId as string;
      const ext = await extensionKnownTo(storage, await findExtension(storage, req.params.name as string, req.auth?.owner, 'manage'), req.auth);
      const name = ext?.name ?? (req.params.name as string);
      if (!ext) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found`));
        return;
      }

      // Allow operator always; the original owner (or one of their agents
      // carrying ext:write) only on their own installed extensions.
      if (!(await mayManageInstalledExt(req, config, storage, ext.installedBy, { action: 'update-instance', subject: name }))) {
        res.status(403).json(error(config.nodeId, 'INSUFFICIENT_ROLE', 'Not authorized'));
        return;
      }

      const notFound = () => res.status(404).json(error(config.nodeId, 'NOT_FOUND',
        `Instance "${instanceId}" not found for extension "${name}"`));
      let instance = await storage.getExtensionInstance(name, instanceId);
      if (!instance) {
        notFound();
        return;
      }

      const { config: newConfig, status, translations } = req.body as {
        config?: Record<string, unknown>;
        status?: 'active' | 'paused';
        translations?: Record<string, Record<string, string>>;
      };

      if (newConfig !== undefined && (typeof newConfig !== 'object' || newConfig === null || Array.isArray(newConfig))) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'config must be an object'));
        return;
      }
      if (status !== undefined && status !== 'active' && status !== 'paused') {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'status must be "active" or "paused"'));
        return;
      }

      const instSecretKeys = getInstanceSecretKeys(ext);
      // The merge carries the stored secrets forward from a read, so the write lands only while the
      // row is still the one read; a concurrent write (a secret rotated by another session of the
      // installer) makes this read again and merge onto it, so neither write is lost (F-bde5fb14b1).
      let updated: ExtensionInstanceRecord | null = null;
      for (let attempt = 0; attempt < 3 && !updated; attempt++) {
        if (attempt > 0) {
          instance = await storage.getExtensionInstance(name, instanceId);
          if (!instance) {
            notFound();
            return;
          }
        }
        const read: ExtensionInstanceRecord = instance!;
        const updates: Partial<ExtensionInstanceRecord> = {
          updatedAt: new Date().toISOString(),
        };
        if (newConfig !== undefined) {
          // Carry forward existing encrypted secrets the masked UI didn't resubmit, then encrypt.
          // Strip client-supplied ciphertext BEFORE the merge, so the only encrypted values in play
          // are the stored ones this carries forward.
          const { config: cleanNewConfig } = stripClientEncryptedValues(newConfig);
          const merged = preserveMaskedSecrets(cleanNewConfig ?? {}, read.config, instSecretKeys);
          const encInstConfig = encryptSecretFields(merged, instSecretKeys, getEncryptionKey(config), { extension: ext.name, instance: read.id });
          if (encInstConfig === null) {
            res.status(503).json(error(config.nodeId, 'ENCRYPTION_NOT_CONFIGURED',
              'Encryption key not configured. Set AIMEAT_ENCRYPTION_KEY to store secret instance config.'));
            return;
          }
          updates.config = encInstConfig;
        }
        if (status !== undefined) updates.status = status;
        if (translations !== undefined) updates.translations = translations;
        updated = await storage.updateExtensionInstanceIf(name, instanceId,
          { config: read.config, status: read.status, translations: read.translations }, updates);
      }
      if (!updated) {
        res.status(409).json(error(config.nodeId, 'CONFLICT',
          `Instance "${instanceId}" of "${name}" kept changing while this change was saved. Nothing was written; read it again and send the change once more.`));
        return;
      }

      logger.info(`Extension instance updated: ${name}/${instanceId}`, { by: req.auth!.sub });

      res.json(success(config.nodeId, {
        instance: { ...updated, config: maskSecretFields(updated.config, instSecretKeys) },
      }, [
        { description: 'View instance', method: 'GET', url: `/v1/extensions/${name}/instances/${instanceId}` },
        { description: 'List instances', method: 'GET', url: `/v1/extensions/${name}/instances` },
      ]));
      emitChange('extensions');
    } catch (err) {
      logger.error('Failed to update extension instance', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to update extension instance'));
    }
  });

  // ── DELETE /v1/extensions/:name/instances/:instanceId — Delete instance ──
  router.delete('/v1/extensions/:name/instances/:instanceId', requireAuth(), requireScope('ext:write'), async (req, res) => {
    try {
      const instanceId = req.params.instanceId as string;
      const ext = await extensionKnownTo(storage, await findExtension(storage, req.params.name as string, req.auth?.owner, 'manage'), req.auth);
      const name = ext?.name ?? (req.params.name as string);
      if (!ext) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found`));
        return;
      }

      // Allow operator always; the original owner (or one of their agents
      // carrying ext:write) only on their own installed extensions.
      if (!(await mayManageInstalledExt(req, config, storage, ext.installedBy, { action: 'delete-instance', subject: name }))) {
        res.status(403).json(error(config.nodeId, 'INSUFFICIENT_ROLE', 'Not authorized'));
        return;
      }

      const instance = await storage.getExtensionInstance(name, instanceId);
      if (!instance) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND',
          `Instance "${instanceId}" not found for extension "${name}"`));
        return;
      }

      // Clean ext:{name}.{instanceId} namespace memory
      const instanceNamespace = `ext:${name}.${instanceId}`;
      const instanceMemory = await storage.listMemory(instanceNamespace);
      for (const record of instanceMemory) {
        await storage.deleteMemory(instanceNamespace, record.key);
      }
      if (instanceMemory.length > 0) {
        logger.info(`Cleaned ${instanceMemory.length} memory keys from namespace: ${instanceNamespace}`);
      }

      await storage.deleteExtensionInstance(name, instanceId);
      logger.info(`Extension instance deleted: ${name}/${instanceId}`, { by: req.auth!.sub });

      res.json(success(config.nodeId, { deleted: instanceId }, [
        { description: 'List instances', method: 'GET', url: `/v1/extensions/${name}/instances` },
        { description: 'View extension', method: 'GET', url: `/v1/extensions/${name}` },
      ]));
      emitChange('extensions');
    } catch (err) {
      logger.error('Failed to delete extension instance', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to delete extension instance'));
    }
  });

  // ── GET /v1/extensions/:name/instances/:instanceId/translations — Public translations ──
  router.get('/v1/extensions/:name/instances/:instanceId/translations', async (req, res) => {
    try {
      // Public: the stored name or the holder's alias, never a caller's own (services/component-address/address.ts).
      const found = await findExtension(storage, req.params.name as string);
      const ext = await extensionKnownTo(storage, found, req.auth);
      const name = ext?.name ?? (req.params.name as string);
      const instanceId = req.params.instanceId as string;
      const locale = (req.query.locale as string) || 'en';

      const instance = found && !ext ? null : await storage.getExtensionInstance(name, instanceId);
      if (!instance) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND',
          `Instance "${instanceId}" not found for extension "${name}"`));
        return;
      }

      const translations = instance.translations?.[locale] || {};
      res.json(success(config.nodeId, { locale, translations }));
    } catch (err) {
      logger.error('Failed to get instance translations', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to get instance translations'));
    }
  });
}
