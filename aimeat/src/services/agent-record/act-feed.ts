/**
 * @file src/services/agent-record/act-feed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One line on the owner's feed for something one of their agents did in their place: it
 *   changed another agent's directives, paused its task, approved a goal, changed a schema lock. The
 *   owner reads which agent did it and to what, without opening each page (Jouni, 2026-12-25).
 *
 *   Called after the write, by the service function REST, MCP and the CLI share. The owner in person
 *   writes no line here: they know what they did. Never throws, as recordAccountEvent never does.
 * @structure AgentAct · recordAgentAct(deps, caller, act)
 * @usage await recordAgentAct({ storage, config }, caller, { act: 'task_paused', name: 'worker', what: task.title, subject: gaii });
 * @version-history
 *   2026-12-29 — computer_removed (services/agents/remove-computer.ts).
 *   v1.0.0 — 2026-12-25 — Initial (security review, items E1.1 to E1.7).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { recordAccountEvent } from '../account/events.js';
import { agentPageUrl } from '../permission-ask.js';
import { parseGAII } from '../../utils/gaii.js';
import type { CallerContext } from '../caller-context.js';

/** What was done. Each one has its sentence in public/views/home/feed.js (home.feed.agentAct.*). */
export type AgentActName =
  | 'identity_removed' | 'own_identity_removed'
  | 'directives_set' | 'directives_reset'
  | 'hello_test_asked'
  | 'task_paused' | 'task_started' | 'task_restarted' | 'task_released' | 'task_changes_asked'
  | 'start_words_set' | 'start_words_default'
  | 'goal_approved'
  | 'lock_set' | 'lock_removed'
  // Items E2.1 to E2.7.
  | 'secret_address_set' | 'secret_address_removed'
  | 'secret_use_allowed' | 'secret_use_declined'
  | 'outside_app_use_allowed' | 'outside_app_use_declined' | 'outside_app_use_withdrawn'
  | 'purchase_limit_set' | 'purchase_limit_removed'
  | 'lia_owner_choice'
  | 'organism_joined'
  // A computer that ran the person's agents: `what` is its name and the agents whose keys ended.
  | 'computer_removed'
  // A post that waited on a connected account.
  | 'post_approved' | 'post_refused';

export interface AgentAct {
  act: AgentActName;
  /** The agent it was done to, by name; absent when the act has no agent as its object. */
  name?: string;
  /** What it concerned: a task's title, a goal's title, a key, the words of a list. */
  what?: string;
  /** Where the row opens. Without it, the page of the agent it was done to. */
  link?: string;
  /** The exact thing: a GAII, a goal's id, a key. */
  subject?: string;
}

/** A row is one line on a page: a long title or list is cut. */
const WHAT_MAX = 160;

/** Write the line, when `caller` is an agent of the account. */
export async function recordAgentAct(
  deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext, act: AgentAct,
): Promise<void> {
  if (caller.inPerson || caller.kind !== 'agent' || caller.anonymous) return;
  const page = act.name ? agentPageUrl(deps.config.baseUrl, act.name) : '';
  await recordAccountEvent(deps.storage, {
    ownerGhii: caller.ownerGhii,
    kind: 'agent_acted_for_you',
    actorGaii: caller.principal,
    data: {
      by: parseGAII(caller.principal)?.agent ?? caller.principal,
      act: act.act,
      ...(act.name ? { name: act.name } : {}),
      ...(act.what ? { what: act.what.slice(0, WHAT_MAX) } : {}),
    },
    link: act.link ?? (page ? page.slice(page.indexOf('/v1/')) : ''),
    subject: act.subject ?? '',
  }, deps.config);
}
