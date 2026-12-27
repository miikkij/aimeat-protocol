/**
 * @file src/mcp/build-with-you.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node MCP surface for "build it with you": aimeat_build_request_submit,
 *   aimeat_build_request_status and aimeat_trail_list. Each calls the function the REST route calls
 *   (services/builder/with-you.ts, services/activity/place-trail.ts), so who may do what exists once. Nothing is
 *   decided in this file.
 * @structure registerBuildWithYouTools(mcp, storage, config, caller)
 * @usage registerBuildWithYouTools(mcp, storage, config, caller);   // mcp/register-all.ts
 * @version-history
 *   v1.2.0 — 2026-12-05 — aimeat_trail_list with `export` starts, reads or cancels the approvals
 *     package of the account or of an organism (services/owner-export/approvals-export-ops.ts).
 *   v1.1.0 — 2026-11-26 — aimeat_trail_list takes actor, app and summary (services/activity/place-trail.ts).
 *   v1.0.0 — 2026-11-01 — Initial ("Rakennamme kanssasi").
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { withCaughtError } from './tool-fault.js';
import { BuildError, readOp, submitOp } from '../services/builder/with-you.js';
import { readOwnTrail, TrailError } from '../services/activity/place-trail.js';
import { approvalsExportStatus, cancelApprovalsExport, startApprovalsExport, type ApprovalsTarget } from '../services/owner-export/approvals-export-ops.js';

export function registerBuildWithYouTools(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const deps = { storage, config };
  const ok = (obj: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(obj) }] });
  // Each handler calls its operation in its own body, as the REST route does: the field-reach
  // measurement pairs the two by the function both call.
  const fail = (err: unknown) => {
    if (err instanceof BuildError || err instanceof TrailError) return toolError(err.code, err.message);
    return withCaughtError(toolError('BUILD_REQUEST_ERROR', err instanceof Error ? err.message : String(err)), err);
  };
  const iso = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined);

  mcp.registerTool('aimeat_build_request_submit', {
    description: descriptionFor('aimeat_build_request_submit'),
    inputSchema: zodShapeFor('aimeat_build_request_submit'),
    annotations: annotationsFor('aimeat_build_request_submit'),
  }, async (args) => {
    try { return ok(await submitOp(deps, caller(), args as Record<string, unknown>)); } catch (err) { return fail(err); }
  });

  mcp.registerTool('aimeat_build_request_status', {
    description: descriptionFor('aimeat_build_request_status'),
    inputSchema: zodShapeFor('aimeat_build_request_status'),
    annotations: annotationsFor('aimeat_build_request_status'),
  }, async () => {
    try { return ok(await readOp(deps, caller())); } catch (err) { return fail(err); }
  });

  mcp.registerTool('aimeat_trail_list', {
    description: descriptionFor('aimeat_trail_list'),
    inputSchema: zodShapeFor('aimeat_trail_list'),
    annotations: annotationsFor('aimeat_trail_list'),
  }, async (args) => {
    const a = args as Record<string, unknown>;
    // The approvals export of the account or of an organism: the operations REST calls
    // (services/owner-export/approvals-export-ops.ts), which hold who may ask for which reach.
    if (typeof a.export === 'string') {
      const c = caller();
      if (a.reach === 'organism' && !(typeof a.organism_id === 'string' && a.organism_id)) {
        return toolError('INVALID_INPUT', 'With reach "organism", organism_id names the organism.');
      }
      const target: ApprovalsTarget = a.reach === 'organism' ? { reach: 'organism', organism: a.organism_id as string } : { reach: 'own', owner: c.owner };
      const out = a.export === 'start'
        ? await startApprovalsExport(deps, c, target, {
          ...(a.since !== undefined ? { from: a.since } : {}), ...(a.before !== undefined ? { to: a.before } : {}),
          ...(a.limit !== undefined ? { max_rows: a.limit } : {}), ...(a.lang !== undefined ? { lang: a.lang } : {}),
        })
        : a.export === 'cancel' ? await cancelApprovalsExport(deps, c, target) : await approvalsExportStatus(deps, c, target);
      return out.ok ? ok(out.data) : toolError(out.code, out.message);
    }
    try {
      return ok(await readOwnTrail(storage, caller(), {
        since: iso(a.since), before: iso(a.before), limit: typeof a.limit === 'number' ? a.limit : undefined,
        ...(typeof a.actor === 'string' && a.actor ? { actor: a.actor } : {}),
        ...(typeof a.app === 'string' && a.app ? { app: a.app } : {}),
        ...(a.summary === true ? { summary: true } : {}),
      }, config.nodeId));
    } catch (err) { return fail(err); }
  });
}
