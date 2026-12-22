/**
 * @file src/tool-dispatch/tool-call-defs-app-domains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tools of an app on its own domain, for the shell / local-call dispatch and the
 *   connector MCP: thin proxies over the REST routes in routes/apps/app-domains.ts, which decide who may do
 *   what. test/unit/cli-tool-param-forwarding.test.ts invokes every handler.
 * @structure appDomainCliTools[]
 * @usage import { appDomainCliTools } from './tool-call-defs-app-domains.js';
 * @version-history
 *   v1.0.1 — 2026-12-22 — aimeat_admin_domain_decide forwards `request_id` (F-bea5fe2e01).
 *   v1.0.0 — 2026-12-01 — Initial (wish-appille-oma-domain-fqdn).
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { requiredString, optionalString, optionalBoolean } from './tool-call-helpers.js';

const enc = encodeURIComponent;
const appPath = (owner: string, app: string) => `/v1/apps/${enc(owner)}/${enc(app)}/domains`;
const adminPath = (domain: string) => `/v1/admin/app-domains/${enc(domain)}`;

export const appDomainCliTools: ConnectCliToolDefinition[] = [
  {
    // → GET /v1/apps/:owner/:filename/domains
    name: 'aimeat_app_domain_status',
    handler: ({ client, config }, input) => client.get(appPath(config.owner, requiredString(input, 'app'))),
  },
  {
    // → POST /v1/apps/:owner/:filename/domains
    name: 'aimeat_app_domain_add',
    handler: ({ client, config }, input) => {
      const primary = optionalBoolean(input, 'primary');
      const reason = optionalString(input, 'reason');
      const until = optionalString(input, 'until');
      return client.post(appPath(config.owner, requiredString(input, 'app')), {
        domain: requiredString(input, 'domain'),
        ...(primary !== undefined ? { primary } : {}), ...(reason ? { reason } : {}), ...(until ? { until } : {}),
      });
    },
  },
  {
    // → POST /v1/apps/:owner/:filename/domains/:domain/check
    name: 'aimeat_app_domain_check',
    handler: ({ client, config }, input) =>
      client.post(`${appPath(config.owner, requiredString(input, 'app'))}/${enc(requiredString(input, 'domain'))}/check`, {}),
  },
  {
    // → PATCH /v1/apps/:owner/:filename/domains
    name: 'aimeat_app_domain_set',
    handler: ({ client, config }, input) => {
      const primary = optionalString(input, 'primary');
      const others = optionalString(input, 'others');
      return client.patch(appPath(config.owner, requiredString(input, 'app')), { ...(primary ? { primary } : {}), ...(others ? { others } : {}) });
    },
  },
  {
    // → DELETE /v1/apps/:owner/:filename/domains/:domain
    name: 'aimeat_app_domain_remove',
    handler: ({ client, config }, input) =>
      client.delete(`${appPath(config.owner, requiredString(input, 'app'))}/${enc(requiredString(input, 'domain'))}`),
  },
  {
    // → GET /v1/admin/app-domains
    name: 'aimeat_admin_domains',
    handler: ({ client }, input) => {
      const state = optionalString(input, 'state');
      return client.get(`/v1/admin/app-domains${state ? `?state=${enc(state)}` : ''}`);
    },
  },
  {
    // → POST /v1/admin/app-domains/:domain/decision | /suspend | /resume, or DELETE /v1/admin/app-domains/:domain
    name: 'aimeat_admin_domain_decide',
    handler: ({ client }, input) => {
      const path = adminPath(requiredString(input, 'domain'));
      const decision = requiredString(input, 'decision');
      const note = optionalString(input, 'note');
      if (decision === 'remove') return client.delete(path);
      if (decision === 'suspend') return client.post(`${path}/suspend`, note ? { reason: note } : {});
      if (decision === 'resume') return client.post(`${path}/resume`, {});
      const requestId = optionalString(input, 'request_id');
      return client.post(`${path}/decision`, { decision, ...(note ? { note } : {}), ...(requestId ? { request_id: requestId } : {}) });
    },
  },
];
