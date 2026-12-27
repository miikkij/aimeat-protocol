/**
 * @file src/mcp/app-feedback.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app feedback tools on the node's MCP server: give feedback on somebody's app, and
 *   read, handle, raise into the wish list and withdraw it. Each tool calls the function in
 *   services/app/feedback-ops.ts that its REST endpoint calls, and answers that function's outcome
 *   (opAnswer), so both interfaces answer from one decision.
 * @structure registerAppFeedbackTools(mcp, storage, config, caller)
 * @usage registerAppFeedbackTools(mcp, storage, config, caller);
 * @version-history
 *   2026-12-26 — A refusal names the app as the caller sent it (consumer accounts phase 3).
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluksen-palautekanava-k-ytt-j-tai-agentti-antaa-palautet).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';
import { opAnswer } from './app-manage-answers.js';
import { toolError } from './tool-error.js';
import { appOwnerName, resolveAppFilename, splitAppRef } from '../services/app-record/app-ref.js';
import {
  readFeedbackFor, sendFeedbackFor, updateFeedbackFor, raiseFeedbackFor, withdrawFeedbackFor, myAppsFeedbackFor,
  type FeedbackRef,
} from '../services/app/feedback-ops.js';

export function registerAppFeedbackTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  /** The session's caller (services/caller-context.ts). */
  caller: () => CallerContext,
): void {
  /** The session's principal in the shape the feedback service takes, with whether it is the anonymous one. */
  const who = () => {
    const session = caller();
    return { ...session.auth, anonymous: session.anonymous };
  };

  /** "owner/name" or "name" (one of the caller's own) as the service's ref, the name resolved to its file. */
  const refOf = async (app: string): Promise<FeedbackRef> => {
    const { owner, name } = splitAppRef(app);
    const ownerName = owner ? appOwnerName(owner) : caller().owner;
    return { owner: ownerName, filename: await resolveAppFilename(storage, { ownerName }, name), sent: name };
  };

  mcp.registerTool('aimeat_app_feedback_send', {
    description: descriptionFor('aimeat_app_feedback_send'),
    inputSchema: zodShapeFor('aimeat_app_feedback_send'),
    annotations: annotationsFor('aimeat_app_feedback_send'),
  }, async ({ app, kind, text, context, ai_provenance, ai_provenance_id }) =>
    opAnswer(await sendFeedbackFor(storage, config, who(), await refOf(app), { kind, text, context, ai_provenance, ai_provenance_id })));

  mcp.registerTool('aimeat_app_feedback_list', {
    description: descriptionFor('aimeat_app_feedback_list'),
    inputSchema: zodShapeFor('aimeat_app_feedback_list'),
    annotations: annotationsFor('aimeat_app_feedback_list'),
  }, async ({ app, status }) => {
    if (!app) return opAnswer(await myAppsFeedbackFor(storage, config, who(), { status }));
    return opAnswer(await readFeedbackFor(storage, config, who(), await refOf(app), { status: status === 'all' ? undefined : status ?? 'open' }));
  });

  mcp.registerTool('aimeat_app_feedback_update', {
    description: descriptionFor('aimeat_app_feedback_update'),
    inputSchema: zodShapeFor('aimeat_app_feedback_update'),
    annotations: annotationsFor('aimeat_app_feedback_update'),
  }, async ({ app, id, status, reply, version, duplicate_of, ai_provenance, ai_provenance_id }) => {
    let v: number | string | undefined = version;
    if (typeof version === 'string' && version !== 'next') {
      if (!/^\d+$/.test(version)) return toolError('INVALID_INPUT', 'version is a published version number such as "7", or "next".');
      v = Number(version);
    }
    return opAnswer(await updateFeedbackFor(storage, config, who(), await refOf(app), id, { status, reply, version: v, duplicate_of, ai_provenance, ai_provenance_id }));
  });

  mcp.registerTool('aimeat_app_feedback_to_roadmap', {
    description: descriptionFor('aimeat_app_feedback_to_roadmap'),
    inputSchema: zodShapeFor('aimeat_app_feedback_to_roadmap'),
    annotations: annotationsFor('aimeat_app_feedback_to_roadmap'),
  }, async ({ app, id, what }) =>
    opAnswer(await raiseFeedbackFor(storage, config, who(), await refOf(app), id, { what })));

  mcp.registerTool('aimeat_app_feedback_withdraw', {
    description: descriptionFor('aimeat_app_feedback_withdraw'),
    inputSchema: zodShapeFor('aimeat_app_feedback_withdraw'),
    annotations: annotationsFor('aimeat_app_feedback_withdraw'),
  }, async ({ app, id }) =>
    opAnswer(await withdrawFeedbackFor(storage, config, who(), await refOf(app), id)));
}
