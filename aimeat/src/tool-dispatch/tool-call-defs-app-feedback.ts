/**
 * @file src/tool-dispatch/tool-call-defs-app-feedback.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app feedback part of the shell / local-call dispatch: each tool forwards every
 *   published parameter to its REST endpoint under /v1/apps/:owner/:filename/feedback (or
 *   /v1/apps/feedback for the owner's overview), which calls services/app/feedback-ops.ts.
 * @structure appFeedbackCliTools[] — the handler table, spread by tool-call-defs-core.ts
 * @usage import { appFeedbackCliTools } from './tool-call-defs-app-feedback.js';
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluksen-palautekanava-k-ytt-j-tai-agentti-antaa-palautet).
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString, optionalString, optionalRecord, query, withProvenanceFields } from './tool-call-helpers.js';

/** "owner/name" or "name" (the caller's own, `me` on the endpoint) as the endpoint's path. */
function appPath(input: JsonObject): string {
  const app = requiredString(input, 'app');
  const slash = app.indexOf('/');
  const owner = slash > 0 ? app.slice(0, slash) : 'me';
  const name = slash > 0 ? app.slice(slash + 1) : app;
  return `/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/feedback`;
}

export const appFeedbackCliTools: ConnectCliToolDefinition[] = [
  {
    name: 'aimeat_app_feedback_send',
    handler: ({ client }, input) => client.post(appPath(input), withProvenanceFields({
      kind: optionalString(input, 'kind'),
      text: requiredString(input, 'text'),
      context: optionalRecord(input, 'context'),
    }, input)),
  },
  {
    name: 'aimeat_app_feedback_list',
    handler: ({ client }, input) => {
      const status = optionalString(input, 'status');
      if (!optionalString(input, 'app')) return client.get(`/v1/apps/feedback${query({ status })}`);
      return client.get(`${appPath(input)}${query({ status: status === 'all' ? undefined : status ?? 'open' })}`);
    },
  },
  {
    name: 'aimeat_app_feedback_update',
    handler: ({ client }, input) => {
      const version = optionalString(input, 'version');
      return client.patch(`${appPath(input)}/${encodeURIComponent(requiredString(input, 'id'))}`, withProvenanceFields({
        status: optionalString(input, 'status'),
        reply: optionalString(input, 'reply'),
        version: version && /^\d+$/.test(version) ? Number(version) : version,
        duplicate_of: optionalString(input, 'duplicate_of'),
      }, input));
    },
  },
  {
    name: 'aimeat_app_feedback_to_roadmap',
    handler: ({ client }, input) => client.post(
      `${appPath(input)}/${encodeURIComponent(requiredString(input, 'id'))}/roadmap`,
      { what: optionalString(input, 'what') },
    ),
  },
  {
    name: 'aimeat_app_feedback_withdraw',
    handler: ({ client }, input) => client.delete(`${appPath(input)}/${encodeURIComponent(requiredString(input, 'id'))}`),
  },
];
