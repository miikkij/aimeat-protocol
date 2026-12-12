/**
 * @file src/services/home/agent-kinds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which of four kinds an agent is, as the Agents page groups them (decision
 *   decision-agenttij-rjestelm-nelj-lajia-yksi-agenttisivu-yksi-ty-n-mall, 2026-12-12):
 *
 *   - `ai`: an AI the person connected from their own client (Claude, ChatGPT, Codex). It works
 *     while the person talks to it, in its own program.
 *   - `agent`: a worker that chooses its own steps: it wakes on a message, a workspace record, a
 *     task, or it is always on.
 *   - `routine`: a worker whose only work comes from a schedule and that hears neither messages nor
 *     records: the same job at the same time.
 *   - `app`: a key an app or an outside service uses. Nothing on this node runs it: no run mode, no
 *     schedule, no crew definition and no computer.
 *
 *   The rule is a default. The person can move an agent to another group, and their choice is the
 *   memory record `home.agents.kinds` (`{ kinds: { <agent name>: <kind> } }`), which their own AI
 *   reads and writes with the memory tools it already has; no route or tool of its own.
 * @structure AgentKind · AGENT_KINDS · AGENT_KINDS_KEY · WorkerFacts · kindOfWorker · readKindOverrides
 * @usage const kind = overrides[a.name] ?? kindOfWorker({ runMode: a.runMode, hasJob, hears, watches, hasDefinition, hasConnector });
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import type { Storage } from '../../storage/interface.js';

export type AgentKind = 'ai' | 'agent' | 'routine' | 'app';

export const AGENT_KINDS: readonly AgentKind[] = ['ai', 'agent', 'routine', 'app'];

/** The owner's memory record that holds the person's own grouping. */
export const AGENT_KINDS_KEY = 'home.agents.kinds';

/** What the projection knows about a worker when it decides the kind. */
export interface WorkerFacts {
  runMode: string | null | undefined;
  /** An enabled schedule of kind agent_task names it. */
  hasJob: boolean;
  /** Its crew definition wakes on messages or DMs; null when there is no definition. */
  hears: boolean | null;
  /** How many workspace spaces its definition watches. */
  watches: number;
  /** It has a published crew definition on this node. */
  hasDefinition: boolean;
  /** A computer runs it or waits for it. */
  hasConnector: boolean;
}

/** The default kind of a worker (an agent the node made and a computer runs). */
export function kindOfWorker(f: WorkerFacts): AgentKind {
  if (f.runMode === 'resident') return 'agent';
  if (f.hasJob && f.hears !== true && f.watches === 0) return 'routine';
  if (!f.runMode && !f.hasJob && !f.hasDefinition && !f.hasConnector) return 'app';
  return 'agent';
}

/** The person's own grouping, by agent name. An unknown kind or a malformed record counts as none. */
export async function readKindOverrides(storage: Storage, ownerGhii: string): Promise<Record<string, AgentKind>> {
  const row = await storage.getMemory(ownerGhii, AGENT_KINDS_KEY);
  const value = row?.value;
  const kinds = value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>).kinds : null;
  if (!kinds || typeof kinds !== 'object' || Array.isArray(kinds)) return {};
  const out: Record<string, AgentKind> = {};
  for (const [name, kind] of Object.entries(kinds as Record<string, unknown>)) {
    if (typeof kind === 'string' && (AGENT_KINDS as readonly string[]).includes(kind)) out[name] = kind as AgentKind;
  }
  return out;
}
