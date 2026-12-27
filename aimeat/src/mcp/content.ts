/**
 * @file src/mcp/content.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for the content class pipeline (wish-sis-ll-n-purku-luokittelu-ja-owl): an
 *   item's facts and kept text, inspecting one item, a scan over many, the content classes and the
 *   proposals, the OWL ontology, and the owner's settings.
 *
 *   THEY HOLD NO LOGIC OF THEIR OWN. Every tool calls the function the REST route calls
 *   (services/content/service.ts, the same calls routes/content.ts makes) with the session's
 *   caller, so the permission words, the input checks and the node's switch
 *   (`contentClassMode: 'off'` answers NOT_FOUND) are decided in one place. What this file adds is
 *   the tool's input names and the shape of its answer.
 *
 *   ERRORS. A ContentError or ContentClassError is the service's refusal and is answered with its
 *   own code and sentence. Anything else is an internal failure: it is answered with a sentence and
 *   the caught error rides along for the fault log (mcp/tool-fault.ts), never its text.
 * @structure registerContentTools(mcp, storage, config, caller)
 * @usage registerContentTools(mcp, storage, config, caller);
 * @version-history
 *   v1.6.1 — 2026-12-23 — aimeat_content_risk unaccept takes `content_hash` too.
 *   v1.6.0 — 2026-12-23 — aimeat_content_risk accept and release take `content_hash`, the words the
 *     decision was made on (security review portion 41).
 *   v1.5.0 — 2026-11-21 — aimeat_content_hold became aimeat_content_risk: list by status, accept, unaccept,
 *     release (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   v1.4.0 — 2026-11-21 — aimeat_content_hold: the held items and their release (content risk marks).
 *   v1.3.1 — 2026-11-03 — A permission the service refuses an agent is answered as every tool's
 *     SCOPE_DENIED is (mcp/scope-denied-answer.ts): what it may not do yet and the address where its
 *     person allows it.
 *   v1.3.0 — 2026-11-03 — aimeat_content_facts lists by prefix and has_profile (a workspace's shared
 *     fingerprints); aimeat_content_correct takes profile; aimeat_content_settings takes organism_id
 *     and ws for the fingerprint on publication.
 *   v1.2.0 — 2026-11-02 — aimeat_content_facts for one item answers the fingerprint tag when the item
 *     has a profile, and its sections with with_profile (services/content/service.ts factsViewFor).
 *   v1.1.1 — 2026-10-21 — Tools register with mcp.registerTool and the MCP SDK v2 server types, the
 *     form main moved to (plan doc-mvguy322f9se, steps 3 and 4b).
 *   v1.1.0 — 2026-10-21 — aimeat_content_correct: correct an item's classes and extracted values.
 *   v1.0.0 — 2026-10-20 — Initial: aimeat_content_facts, _inspect, _scan, _classes and _settings.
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
import { scopeDeniedText } from './scope-denied-answer.js';
import { checkContentInput } from '../tool-catalog/definitions/content.js';
import {
  factsViewFor, textFor, inspectFor, correctFor, scanFor, scanStatusFor, settingsFor, updateSettingsFor, classesFor, setClassFor,
  removeClassFor, proposalsFor, decideProposalFor, ontologyFor, overviewFor, listFactsFor, riskItemsFor, acceptFor, unacceptFor, releaseFor, ContentError, ContentClassError,
} from '../services/content/service.js';
import { loadWorkspaceContent } from '../services/workspace-read/content.js';

/** A refusal the service wrote, with its code and status. */
function isRefusal(err: unknown): err is { code: string; message: string } {
  if (err instanceof ContentError || err instanceof ContentClassError) return true;
  const e = err as { code?: unknown; status?: unknown } | null;
  return !!e && typeof e.code === 'string' && typeof e.status === 'number';
}

export function registerContentTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  /** The session's caller (services/caller-context.ts): the agent, its owner's GHII and its scopes. */
  caller: () => CallerContext,
): void {
  const deps = { storage, config };
  const ok = (obj: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(obj) }] });
  const fail = (err: unknown, tool: string) => {
    // A permission an agent's person can allow: the answer every tool's SCOPE_DENIED gives
    // (mcp/scope-denied-answer.ts), with the address the person allows it at.
    const needed = err instanceof ContentError && err.code === 'SCOPE_DENIED' ? err.details?.needed : undefined;
    if (Array.isArray(needed)) {
      return { content: [{ type: 'text' as const, text: scopeDeniedText(tool, needed.map(String), { baseUrl: config.baseUrl, agentGaii: caller().principal }) }], isError: true as const };
    }
    if (isRefusal(err)) return toolError(err.code, err.message);
    return withCaughtError(toolError('INTERNAL_ERROR', 'The content class request failed on the node.'), err);
  };

  mcp.registerTool('aimeat_content_facts', { description: descriptionFor('aimeat_content_facts'), inputSchema: zodShapeFor('aimeat_content_facts'),
    annotations: annotationsFor('aimeat_content_facts') },
    async (args) => {
      const checked = checkContentInput('aimeat_content_facts', args);
      if (!checked.ok) return toolError('INVALID_INPUT', checked.message);
      const { kind, key, owner, with_text, with_profile, of_kind, class: classId, stale, limit, after, prefix, has_profile } = args;
      try {
        const who = caller();
        if (checked.mode === 'one') {
          const source = { kind, key, owner };
          const view = await factsViewFor(deps, who, source, { withProfile: with_profile === true });
          if (!with_text) return ok(view);
          let text: { text: string; from: string } | null = null;
          try {
            text = await textFor(deps, who, source);
          } catch (err) {
            // No kept text is an answer here, not a failure: the facts were found.
            if (!(isRefusal(err) && err.code === 'NOT_FOUND')) throw err;
          }
          return ok({ ...view, text: text?.text ?? null, text_from: text?.from ?? null });
        }
        // No filter at all: the overview rides along, as GET /v1/content answers it.
        const filtered = [of_kind, classId, stale, limit, after, prefix, has_profile].some((v) => v !== undefined && v !== null);
        const page = await listFactsFor(deps, who, { kind: of_kind, class: classId, stale, limit, after, prefix, has_profile }, loadWorkspaceContent);
        if (filtered) return ok({ page });
        return ok({ overview: await overviewFor(deps, who), page });
      } catch (err) { return fail(err, 'aimeat_content_facts'); }
    });

  mcp.registerTool('aimeat_content_inspect', { description: descriptionFor('aimeat_content_inspect'), inputSchema: zodShapeFor('aimeat_content_inspect'),
    annotations: annotationsFor('aimeat_content_inspect') },
    async ({ kind, key, owner, stages, force }) => {
      try {
        return ok(await inspectFor(deps, caller(), { source: { kind, key, owner }, stages, force }));
      } catch (err) { return fail(err, 'aimeat_content_inspect'); }
    });

  mcp.registerTool('aimeat_content_correct', { description: descriptionFor('aimeat_content_correct'), inputSchema: zodShapeFor('aimeat_content_correct'),
    annotations: annotationsFor('aimeat_content_correct') },
    async ({ kind, key, owner, classes, fields, extract, profile }) => {
      try {
        return ok(await correctFor(deps, caller(), { source: { kind, key, owner }, classes, fields, extract, profile }));
      } catch (err) { return fail(err, 'aimeat_content_correct'); }
    });

  mcp.registerTool('aimeat_content_scan', { description: descriptionFor('aimeat_content_scan'), inputSchema: zodShapeFor('aimeat_content_scan'),
    annotations: annotationsFor('aimeat_content_scan') },
    async (args) => {
      const checked = checkContentInput('aimeat_content_scan', args);
      if (!checked.ok) return toolError('INVALID_INPUT', checked.message);
      const { scan_id, ...input } = args;
      try {
        if (scan_id) return ok({ scan: scanStatusFor(deps, caller(), scan_id) });
        const { scan, already } = await scanFor(deps, caller(), input);
        return ok({ scan, already_running: already, next: `Follow it with aimeat_content_scan { scan_id: "${scan.id}" }.` });
      } catch (err) { return fail(err, 'aimeat_content_scan'); }
    });

  mcp.registerTool('aimeat_content_classes', { description: descriptionFor('aimeat_content_classes'), inputSchema: zodShapeFor('aimeat_content_classes'),
    annotations: annotationsFor('aimeat_content_classes') },
    async (args) => {
      // The action's fields, and the one it cannot run without (class for set, id for remove,
      // approve and reject), are checked before anything runs.
      const checked = checkContentInput('aimeat_content_classes', args);
      if (!checked.ok) return toolError('INVALID_INPUT', checked.message);
      const { action, class: cls, id, status } = args;
      try {
        const who = caller();
        switch (action) {
          case 'list': return ok({ classes: await classesFor(deps, who) });
          case 'set': return ok({ class: await setClassFor(deps, who, cls) });
          case 'remove': {
            await removeClassFor(deps, who, String(id));
            return ok({ removed: id });
          }
          case 'proposals': return ok({ proposals: await proposalsFor(deps, who, status) });
          case 'approve':
          case 'reject': return ok({ proposal: await decideProposalFor(deps, who, String(id), action) });
          case 'ontology': return ok({ ontology: await ontologyFor(deps, who) });
          default: return toolError('INVALID_INPUT', 'action is list, set, remove, proposals, approve, reject or ontology.');
        }
      } catch (err) { return fail(err, 'aimeat_content_classes'); }
    });

  mcp.registerTool('aimeat_content_settings', { description: descriptionFor('aimeat_content_settings'), inputSchema: zodShapeFor('aimeat_content_settings'),
    annotations: annotationsFor('aimeat_content_settings') },
    async ({ patch, organism_id, ws }) => {
      try {
        const who = caller();
        const target = organism_id !== undefined ? { organismId: organism_id, ws } : null;
        if (patch === undefined) return ok({ settings: await settingsFor(deps, who, target) });
        return ok({ settings: await updateSettingsFor(deps, who, patch, target) });
      } catch (err) { return fail(err, 'aimeat_content_settings'); }
    });

  mcp.registerTool('aimeat_content_risk', { description: descriptionFor('aimeat_content_risk'), inputSchema: zodShapeFor('aimeat_content_risk'),
    annotations: annotationsFor('aimeat_content_risk') },
    async ({ action, ref, status, content_hash }) => {
      try {
        const who = caller();
        if (action === 'list') return ok({ items: await riskItemsFor(deps, who, status) });
        if (action === 'accept') return ok(await acceptFor(deps, who, ref, content_hash));
        if (action === 'unaccept') return ok(await unacceptFor(deps, who, ref, content_hash));
        if (action === 'release') return ok(await releaseFor(deps, who, ref, content_hash));
        return toolError('INVALID_INPUT', 'action is list, accept, unaccept or release.');
      } catch (err) { return fail(err, 'aimeat_content_risk'); }
    });
}
