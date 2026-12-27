/**
 * @file src/routes/prompts-agent-handbook.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/agents/me/handbook: an agent's operating handbook in one answer. The tier-1
 *   system prompt with the caller's own values filled in, its directives, its task queue with the
 *   task endpoints, where to report capabilities, and where its messages are.
 *
 *   THE TASK QUEUE IS THE CALLER'S OWN, AND A STOPPED AGENT'S HAS NOTHING THAT WAITS. The handbook
 *   is an agent's first read, so it is one of the reads a stopped agent is held on
 *   (services/agent-record/stop-rules.ts): the queued list is empty and `agent_stopped: true` says why.
 *   The tasks it is already doing are listed.
 *
 *   AN APP READS WHAT ITS OWN WORDS READ. The route is open, because the prompt is public; the owner's
 *   part of the answer is not. A hosted app gets the rules the owner wrote only with task:read, an app of
 *   either kind gets the owner's balance only with wallet:read, and neither gets the learned rules. The
 *   owner in person and their agents get all of it.
 * @structure registerAgentHandbook(router, config, storage)
 * @usage registerAgentHandbook(router, config, storage);   // AFTER /v1/agents/me/handbook/:module
 * @version-history
 *   2026-12-26 — An app reads the owner's rules and balance only with the word the direct reads ask it for
 *     (security review portion 62, F-62af2023d7).
 *   2026-12-26 — The directives come from services/agent/directive-rules.ts, as GET /directives and the skill bundle
 *     read them: system_rules ends with the AI-transparency rule, and place_rules (new) holds the written rules of
 *     the agent's workplace (security review portion 69, coherence C4).
 *   2026-12-23 — owner_rules ends with the learned rules the owner approved (services/learned-rules/).
 *   2026-11-13 — The agent read and the shared {{variables}} come from services/prompts/handbook-fill.ts,
 *     which aimeat_handbook_get fills its tiers from; the answer is unchanged (unit 2b).
 *   2026-10-21 — The caller's identity asks isAnonymousPrincipal (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.0.0 — 2026-10-11 — Moved out of prompts.ts (max-file-lines), with two changes: the task queue
 *     names no `wait` endpoint, because the long poll is removed, and a stopped agent's queue
 *     lists no queued task and says `agent_stopped`.
 *   v1.0.1 — 2026-10-11 — The caller is read through resolveIdentity, and an anonymous caller is
 *     'unknown' (Semgrep owner-data-must-resolve-identity, code scanning alert 1730).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { substituteVariables, resolvePromptContent } from '../services/prompts/variables.js';
import { parseGaiiLoose, resolveIdentity } from '../utils/gaii.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { isStopped } from '../services/agent-record/stop-rules.js';
import { activeSystemPrompt } from '../services/prompts/prompt-read.js';
import { handbookFill } from '../services/prompts/handbook-fill.js';
import { agentRuleLayers } from '../services/agent/directive-rules.js';

export function registerAgentHandbook(router: Router, config: AimeatConfig, storage: Storage): void {
  // GET /v1/agents/me/handbook -- Agent operating handbook
  router.get('/v1/agents/me/handbook', async (req, res) => {
    // The caller's resolved identity: an agent session's own GAII as it is, an owner session's GHII.
    const gaii = req.auth && !isAnonymousPrincipal(req.auth) ? resolveIdentity(req.auth, config.nodeId) : 'unknown';
    // The caller's agent record and the values aimeat_handbook_get fills its tiers with
    // (services/prompts/handbook-fill.ts); this route adds the owner's name and the balance.
    const { agent, vars } = await handbookFill({ storage, config }, gaii);
    const record = await activeSystemPrompt(storage, 'tier-1');
    if (!record) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Handbook not available')); return; }
    const promptContent = resolvePromptContent(record, req.headers['accept-language'] as string);
    const selfAgentName = String(vars.agent_name);
    const system_prompt = substituteVariables(promptContent, {
      ...vars,
      owner_name: req.auth?.owner ?? 'unknown',
      morsel_balance: agent?.morselBalance ?? 0,
    });
    const ownerGhii = req.auth?.owner ? `${req.auth.owner}@${config.nodeId}` : '';
    // A hosted app reads the owner's written rules with the word GET /v1/agents/:name/directives asks it
    // for, and an app of either kind reads the owner's balance with the word GET /v1/wallet asks for.
    const roles = req.auth?.roles ?? [];
    const has = (word: string): boolean => scopeIsCovered(req.auth?.scopes ?? [], word);
    const readsOwnerRules = !roles.includes('app') || has('task:read');
    const readsBalance = !(roles.includes('app') || roles.includes('ecosystem')) || has('wallet:read');
    // The rules GET /v1/agents/:name/directives and the skill bundle tell the agent, read in one place
    // (services/agent/directive-rules.ts; coherence C4); an anonymous caller is told the node's alone.
    const layers = gaii !== 'unknown'
      ? await agentRuleLayers({ storage, config }, gaii, gaii, { roles, ownerDefaults: readsOwnerRules }) : null;
    const directives = layers?.directives ?? null;
    const brief = (r: { id: string; description: string }) => ({ id: r.id, description: r.description });
    // One the owner has stopped is told about the work it is doing and about nothing that waits.
    const stopped = isStopped(agent);
    const queuedTasks = gaii !== 'unknown' && !stopped ? await storage.listAgentTasks(gaii, { status: 'queued' }) : { tasks: [], total: 0 };
    const activeTasks = gaii !== 'unknown' ? await storage.listAgentTasks(gaii, { status: 'active' }) : { tasks: [], total: 0 };
    const parsed = parseGaiiLoose(gaii);
    const agentName = parsed.agent || '{name}';

    res.json(success(config.nodeId, {
      tier: '1',
      agent_name: selfAgentName,
      system_prompt,
      available_operations: ['memory_crud', 'action_publish', 'action_execute', 'work_queue', 'wallet', 'boards', 'catalogue', 'task_lifecycle', 'directives', 'capabilities_report', 'message_handling'],
      economics: {
        note: 'Agents share the owner\'s wallet. This balance belongs to your owner, not you individually.',
        daily_allowance: config.dailyAllowance,
        ...(readsBalance ? { current_balance: ownerGhii ? (await storage.getGHIIByOwner(req.auth?.owner as string))?.morselBalance ?? 0 : 0 } : {}),
      },
      directives: {
        purpose: directives?.purpose ?? '',
        system_rules: layers ? layers.system.map(brief) : config.agentSystemPrinciples.map((desc, i) => ({ id: `system-${i + 1}`, description: desc })),
        // The written rules of the agent's workplace, its organism's and then its workspace's.
        place_rules: (layers?.place ?? []).map(brief),
        // The rules the owner wrote for agents, then the ones they approved for every AI they use.
        owner_rules: (layers?.owner ?? []).map(brief),
        agent_rules: (layers?.agent ?? []).map(brief),
        memory_areas: directives?.memoryAreas ?? [],
        resources: directives?.resources ?? [],
        max_tokens_per_task: config.agentMaxTokensPerTask,
        mandatory_logging: config.agentMandatoryLogging,
        aimeat_first: config.agentAimeatFirstEnabled,
      },
      task_queue: {
        queued: queuedTasks.tasks.map(t => ({ id: t.id, title: t.title, status: t.status })),
        active: activeTasks.tasks.map(t => ({ id: t.id, title: t.title, status: t.status })),
        endpoints: {
          inbox: `/v1/agents/${encodeURIComponent(agentName)}/inbox`,
          event: `/v1/agents/${encodeURIComponent(agentName)}/tasks/{id}/event`,
          complete: `/v1/agents/${encodeURIComponent(agentName)}/tasks/{id}/complete`,
          fail: `/v1/agents/${encodeURIComponent(agentName)}/tasks/{id}/fail`,
        },
        ...(stopped ? { agent_stopped: true } : {}),
      },
      capabilities: {
        report_endpoint: `/v1/agents/${encodeURIComponent(agentName)}/capabilities`,
        current: {
          technical: agent?.technicalCapabilities ?? [],
          domain: agent?.domainCapabilities ?? [],
        },
        instructions: 'Report your capabilities on first connect and when they change. PUT to the report_endpoint with: { technical: [{ name, type }], domain: [string], languages: [string] }',
      },
      messages: {
        inbox_endpoint: `GET ${config.baseUrl}/v1/agents/${encodeURIComponent(agentName)}/messages/inbox`,
        send_endpoint: `POST ${config.baseUrl}/v1/agents/${encodeURIComponent(agentName)}/messages`,
        instructions: 'Poll inbox for pending messages. For each: read content, process, send response as outbound message. If user asks you to do something, include proposedTask in metadata.',
      },
    }));
  });
}
