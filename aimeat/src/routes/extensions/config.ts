/**
 * @file src/routes/extensions/config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description PATCH /v1/extensions/:name/config: change config values of an installed extension in
 *   place, without a new version. The work is services/extension/config-set.ts, shared with the MCP
 *   tool aimeat_extension_config_set.
 * @structure registerExtensionConfigRoutes(router, config, storage)
 * @usage registerExtensionConfigRoutes(router, config, storage) in routes/extensions.ts
 * @version-history
 *   2026-12-27 — A closed account's extension answers as a missing one (consumer accounts phase 5).
 *   2026-12-10 — The body takes `shared_vault_secrets` instead of `config`: the installer's own vault
 *     secrets the extension uses for every caller (services/extension/shared-vault-secrets.ts).
 *   2026-10-25 — `:name` is read through services/component-address.ts (owner namespaces wish, secaudit2026oct22).
 *   2026-10-25 — emailPolicy 'unrestricted' from a caller that is not an operator caller is asked of the
 *     operators: 202 with `approval_request` when nothing else changed (secaudit2026oct22).
 *   2026-10-25 — The service is told whether the caller may choose a secret's host, which decides whether a host field value it sets counts as declared (secaudit2026oct22).
 *   2026-10-25 — The service is told whether the caller is an operator caller: only one sets emailPolicy (secaudit2026oct22).
 *   v1.0.0 — 2026-10-09 — Initial: the owner points a host field (manifest network.host_fields) at a
 *     new address without reinstalling.
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { logger } from '../../utils/logger.js';
import { getExtSecretKeys, maskSecretFields } from '../../services/extension-record/secrets.js';
import { setExtensionConfig, mayChooseSecretHost } from '../../services/extension/config-set.js';
import { capabilitiesOfRecord } from '../../services/extension-record/capability-declaration.js';
import { mayManageInstalledExt } from './permissions.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { isOperatorCaller } from '../../services/operator/override.js';
import { callerOf } from '../../middleware/caller.js';
import { findExtension } from '../../services/component-address/address.js';
import { extensionKnownTo } from '../../services/extension/withheld.js';
import { requesterOf } from '../../services/publish-requests/ask.js';
import { setSharedVaultSecrets } from '../../services/extension/shared-vault-secrets.js';

export function registerExtensionConfigRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  // ── PATCH /v1/extensions/:name/config — set config values of an installed extension ──
  router.patch('/v1/extensions/:name/config', requireAuth(), requireScope('ext:write'), async (req, res) => {
    try {
      const ext = await extensionKnownTo(storage, await findExtension(storage, req.params.name as string, req.auth?.owner, 'manage'), req.auth);
      const name = ext?.name ?? (req.params.name as string);
      // Not found and not yours read the same, as on every other door of an installed extension.
      if (!ext || !(await mayManageInstalledExt(req, config, storage, ext.installedBy, { action: 'update', subject: name }))) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Extension "${name}" not found`));
        return;
      }
      const caller = callerOf(req, config.nodeId, storage);
      const body = (req.body ?? {}) as { config?: unknown; shared_vault_secrets?: unknown };
      // The installer's own vault secrets this extension uses for every caller: a list of names,
      // set in a call of its own so one call never writes half of what it asked.
      if (body.shared_vault_secrets !== undefined) {
        if (body.config !== undefined) {
          res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Send config and shared_vault_secrets in two calls.'));
          return;
        }
        const shared = await setSharedVaultSecrets({ storage, config }, ext, body.shared_vault_secrets, {
          principal: caller.principal, accountGhii: caller.ownerGhii, mayChooseSecretHosts: mayChooseSecretHost(caller.principalView),
        });
        if (!shared.ok) {
          res.status(shared.status).json(error(config.nodeId, shared.code, shared.message));
          return;
        }
        logger.info(`Extension shared vault secrets set: ${name}`, { by: caller.principal, shared: shared.shared });
        res.json(success(config.nodeId, { name, shared_vault_secrets: shared.shared }, [
          { description: 'Read the extension', method: 'GET', url: `/v1/extensions/${encodeURIComponent(name)}` },
        ]));
        return;
      }
      const out = await setExtensionConfig({ storage, config }, ext, body.config,
        {
          isOperator: await isOperatorCaller(storage, req.auth),
          mayChooseSecretHosts: mayChooseSecretHost(caller.principalView),
          asker: requesterOf({ storage, config }, caller, req.auth?.app),
        });
      if (!out.ok) {
        res.status(out.status).json(error(config.nodeId, out.code, out.message));
        return;
      }
      logger.info(`Extension config set: ${name}`, { by: resolveIdentity(req.auth!, config.nodeId), fields: out.changed });
      const hosts = capabilitiesOfRecord(out.record).hosts;
      // 202 when the only change asked waits for the operators (emailPolicy), as a publish request answers.
      res.status(out.approval_request && out.changed.length === 0 ? 202 : 200).json(success(config.nodeId, {
        name,
        changed: out.changed,
        config: maskSecretFields(out.record.config, getExtSecretKeys(out.record)),
        // What ctx.fetch reaches from the next run on, when the manifest limits it.
        ...(hosts ? { network_hosts: hosts } : {}),
        ...(out.approval_request ? { approval_request: out.approval_request } : {}),
        ...(out.warnings ? { warnings: out.warnings } : {}),
      }, [
        { description: 'Read the extension', method: 'GET', url: `/v1/extensions/${encodeURIComponent(name)}` },
      ]));
    } catch (err) {
      logger.error('Failed to set extension config', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to set extension config'));
    }
  });
}
