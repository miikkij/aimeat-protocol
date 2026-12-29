/**
 * @file tool-call-defs-ai-models.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The System 2 AI tools for the shell / local-call dispatch, the surface a fleet daemon
 *   calls: aimeat_ai_policy_set over GET and PUT /v1/ai/policy. Every declared field is forwarded;
 *   test/unit/cli-tool-param-forwarding.test.ts proves each one leaves the process.
 * @structure aiModelCliTools[] — registered by tool-dispatch/index.ts
 * @version-history
 *   2026-12-29 — aimeat_ai_transcribe and aimeat_ai_embed name their route's own wait (security review portion 92, I-1).
 *   v1.7.0 — 2026-12-22 — aimeat_ai_provider_key_allow over PUT /v1/ai/providers/:id/key { confirm_hosts }.
 *   v1.6.0 — 2026-11-20 — aimeat_ai_provider_model_set over PUT /v1/ai/providers/:id/model.
 *   v1.5.0 — 2026-10-31 — aimeat_ai_gen_rules and aimeat_ai_gen_rules_set over GET and PUT /v1/ai/gen-rules.
 *   v1.4.0 — 2026-10-05 — Each definition writes its `name` literally beside the catalog spread, so
 *     check:field-reach's CodeQL query sees these tools; the connector serves them through here now
 *     (secaudit 2026-10, M3).
 *   v1.3.0 — 2026-09-28 — AI roles: aimeat_ai_roles and aimeat_ai_role_set over GET and PUT /v1/ai/roles;
 *     aimeat_ai_transcribe and aimeat_ai_embed forward `role`.
 *   v1.2.0 — 2026-09-28 — aimeat_ai_capabilities, aimeat_ai_models, aimeat_ai_transcribe and
 *     aimeat_ai_embed (System 2 plan, V5).
 *   v1.1.0 — 2026-09-28 — aimeat_ai_providers, aimeat_ai_provider_test and aimeat_ai_routing_set
 *     (System 2 plan, V3).
 *   v1.0.0 — 2026-09-28 — Initial (System 2 plan, V2).
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { optionalBoolean, optionalRecord, optionalString, requiredArray, requiredString } from './tool-call-helpers.js';
import { aiModelTools as catalog } from '../tool-catalog/definitions/ai-models.js';
import { ROUTE_WAIT_MS } from '../services/ai/turn-timeout.js';

const def = (name: string) => catalog.find((t) => t.name === name)!;

export const aiModelCliTools: ConnectCliToolDefinition[] = [
  {
    ...def('aimeat_ai_policy_set'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_policy_set',
    handler: ({ client }, input) => {
      const policy = optionalRecord(input, 'policy');
      const token = optionalString(input, 'confirm_token');
      // Nothing given reads; anything given goes to the node as given, which answers a token
      // without a policy with the reason rather than this door dropping it.
      if (!policy && token === undefined) return client.get('/v1/ai/policy');
      return client.put('/v1/ai/policy', { ...(policy ? { policy } : {}), ...(token !== undefined ? { confirm_token: token } : {}) });
    },
  },
  {
    ...def('aimeat_ai_gen_rules'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_gen_rules',
    handler: ({ client }) => client.get('/v1/ai/gen-rules'),
  },
  {
    ...def('aimeat_ai_gen_rules_set'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_gen_rules_set',
    handler: ({ client }, input) => {
      const genRules = optionalRecord(input, 'gen_rules');
      const token = optionalString(input, 'confirm_token');
      // The node answers a missing gen_rules with the reason, so nothing is decided here.
      return client.put('/v1/ai/gen-rules', { ...(genRules ? { gen_rules: genRules } : {}), ...(token !== undefined ? { confirm_token: token } : {}) });
    },
  },
  {
    ...def('aimeat_ai_providers'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_providers',
    handler: ({ client }) => client.get('/v1/ai/providers'),
  },
  {
    ...def('aimeat_ai_provider_key_allow'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_provider_key_allow',
    handler: ({ client }, input) => client.put(
      `/v1/ai/providers/${encodeURIComponent(requiredString(input, 'provider'))}/key`,
      { confirm_hosts: requiredArray(input, 'hosts') },
    ),
  },
  {
    ...def('aimeat_ai_provider_test'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_provider_test',
    handler: ({ client }, input) => {
      const capability = optionalString(input, 'capability');
      const accept = optionalBoolean(input, 'accept_cost');
      return client.post(`/v1/ai/providers/${encodeURIComponent(requiredString(input, 'provider'))}/test`, {
        ...(capability !== undefined ? { capability } : {}), ...(accept !== undefined ? { accept_cost: accept } : {}),
      });
    },
  },
  {
    ...def('aimeat_ai_routing_set'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_routing_set',
    handler: ({ client }, input) => {
      const routing = optionalRecord(input, 'routing');
      const token = optionalString(input, 'confirm_token');
      if (!routing && token === undefined) return client.get('/v1/ai/routing');
      return client.put('/v1/ai/routing', { ...(routing ? { routing } : {}), ...(token !== undefined ? { confirm_token: token } : {}) });
    },
  },
  {
    ...def('aimeat_ai_provider_model_set'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_provider_model_set',
    handler: ({ client }, input) => {
      const capability = optionalString(input, 'capability');
      const token = optionalString(input, 'confirm_token');
      return client.put(`/v1/ai/providers/${encodeURIComponent(requiredString(input, 'provider'))}/model`, {
        model: requiredString(input, 'model'),
        ...(capability !== undefined ? { capability } : {}), ...(token !== undefined ? { confirm_token: token } : {}),
      });
    },
  },
  {
    ...def('aimeat_ai_capabilities'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_capabilities',
    handler: ({ client }, input) => {
      const app = optionalString(input, 'app_id');
      return client.get(`/v1/ai/capabilities${app !== undefined ? `?app_id=${encodeURIComponent(app)}` : ''}`);
    },
  },
  {
    ...def('aimeat_ai_models'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_models',
    handler: ({ client }, input) => {
      const q = new URLSearchParams();
      for (const k of ['capability', 'type', 'status'] as const) {
        const v = optionalString(input, k);
        if (v !== undefined) q.set(k, v);
      }
      const allowed = optionalBoolean(input, 'allowed');
      if (allowed !== undefined) q.set('allowed', String(allowed));
      return client.get(`/v1/ai/models${q.size ? `?${q}` : ''}`);
    },
  },
  {
    ...def('aimeat_ai_transcribe'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_transcribe',
    waitMs: ROUTE_WAIT_MS['/v1/ai/transcribe'],
    handler: ({ client }, input) => {
      const body: Record<string, unknown> = { storage_key: requiredString(input, 'storage_key') };
      for (const k of ['filename', 'language', 'model', 'provider', 'app_id', 'role'] as const) {
        const v = optionalString(input, k);
        if (v !== undefined) body[k] = v;
      }
      return client.post('/v1/ai/transcribe', body);
    },
  },
  {
    ...def('aimeat_ai_embed'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_embed',
    waitMs: ROUTE_WAIT_MS['/v1/ai/embed'],
    handler: ({ client }, input) => {
      const body: Record<string, unknown> = { input: requiredArray(input, 'input') };
      for (const k of ['model', 'provider', 'app_id', 'role'] as const) {
        const v = optionalString(input, k);
        if (v !== undefined) body[k] = v;
      }
      return client.post('/v1/ai/embed', body);
    },
  },
  {
    ...def('aimeat_ai_roles'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_roles',
    handler: ({ client }) => client.get('/v1/ai/roles'),
  },
  {
    ...def('aimeat_ai_role_set'),
    // Written out for the static analysis (check:field-reach reads a literal name).
    name: 'aimeat_ai_role_set',
    handler: ({ client }, input) => {
      const roles = optionalRecord(input, 'roles');
      const bindings = optionalRecord(input, 'bindings');
      const token = optionalString(input, 'confirm_token');
      // Everything given goes to the node as given; the node answers a call with neither roles nor
      // bindings with the reason (AI_ROLES_INVALID) rather than this code path dropping it.
      return client.put('/v1/ai/roles', {
        ...(roles ? { roles } : {}), ...(bindings ? { bindings } : {}), ...(token !== undefined ? { confirm_token: token } : {}),
      });
    },
  },
];
