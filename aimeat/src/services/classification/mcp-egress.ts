/**
 * @file src/services/classification/mcp-egress.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The classification check of a call this node proxies to an attached MCP server: the
 *   third exit site of the one rule, after an outside AI model (external-ai.ts through reader.ts
 *   useForAi) and federation (egress.ts). services/mcp-client/invoke.ts callRemoteTool asks it before
 *   anything is sent, and the decision is the reader's leave() with the destination `external`.
 *
 *   HOW ARGUMENTS ARE TIED TO A LABEL. At the other exit sites the node itself loads a stored record
 *   and sends it, so the record's label is known. Here the caller hands over free arguments, and the
 *   node cannot know which record an AI read them from. What the node has is the text itself, and the
 *   classification already has a way to label text with no model: the detection rules of the policy
 *   (detect.ts), the same rules that label content when it is written. So:
 *     1. the text of the arguments (every string, number and property name) is read with the rules of
 *        the caller's own account: the node's rules and the owner's;
 *     2. the most sensitive label a matching rule asks for is the label the content reads as at least
 *        (leave()'s `atLeast`), at the address `mcp.call.<server>.<tool>` in the caller's account;
 *     3. leave() decides as for any content of that account going to an outside service: it stays
 *        when it ranks above the calling agent's clearance, when its label hides it from AI, when its
 *        label refuses a model that runs elsewhere and the agent did not report a local one, and when
 *        a regulated data domain holds it back. The refusal is audited there.
 *
 *   WHO IS CHECKED. An AI: an agent, an ecosystem app, and any credential that is not the account
 *   holder in person. A person signed in themselves is not: their own content is theirs to send, which
 *   is what leave() decides for a person in a personal scope. A hosted app under its owner's grant is
 *   not either, for the same reason.
 *
 *   WHAT IT CANNOT SEE, stated plainly because a control that claims more is worse than none:
 *   - where the content came from. A record of an organism that no rule matches goes through, although
 *     the same record sent by the node itself (an export, a share link) would stay;
 *   - content that was reworded, translated, encoded or split over several calls;
 *   - text past the first MCP_EGRESS_TEXT characters of the arguments;
 *   - a rule scoped to an organism, a workspace or a content kind other than memory. A rule with a key
 *     prefix applies only when the prefix matches the address, so `mcp.call.` writes a rule for these
 *     calls alone and `mcp.call.<server>.` for one server;
 *   - the answer that comes back. This is a check on what leaves.
 *   With classification off for the node or for the caller's account it reads nothing and passes.
 *
 *   WHEN THE RULES DO NOT FINISH. The rules have a time budget per account and per node for each
 *   minute (detect.ts), which a written item answers by waiting in a queue for a later pass. A call
 *   cannot wait, so a call whose rules the budget skipped is SENT AND MARKED: the verdict says
 *   `unchecked`, the usage row and the SIEM event carry it, and what the rules that did run found
 *   still decides. Refusing instead was tried first and measured on 2026-12-05: on a machine at 100%
 *   CPU one pass of the five default rules took 140 to 300 ms of wall clock, so about fifteen calls
 *   used up an account's 3 seconds and every later call of that account was refused for the rest of
 *   the minute, by load alone. A node that is busy would have stopped its agents' tools. A failure of
 *   the check itself (a policy or an agent that cannot be read) is different: it refuses the call with
 *   CLASSIFICATION_BUSY, because a failed read must not open what a label closes.
 *   THE CALLER CANNOT SPEND THAT BUDGET ITSELF (decided 2026-12-14, secaudit 2026-12, F-eddbbc17b6).
 *   An agent may add a rule to its owner's policy at once, since adding only tightens; a slow rule of
 *   its own and calls of filler text used up the account's minute, and a call holding a password
 *   then left unchecked. Rules an agent or app added now spend a budget of their own
 *   (rule-authors.ts): spending it skips only those rules, and the node's and the person's rules
 *   still run and decide.
 *   THE NODE'S AND THE PERSON'S RULES RUN OUTSIDE THE MINUTE (decided 2026-12-14). On a loaded
 *   machine filler text alone spent the account's minute, and a later call left without those rules.
 *   For a call that leaves they now run whatever the account's and the node's minute has left
 *   (detect.ts `outsideMinute`); the limit of each rule and of each window of text still holds, so a
 *   call costs at most eleven windows' limit. Only a rule an agent or app added, or a window's limit,
 *   can leave a call unchecked now, and such a call is still sent and marked.
 *
 *   COST. With classification on: the node policy and the owner's layer (two reads), and the rules
 *   over at most eleven windows of text. The agent's record is read only when a rule matched. The
 *   rule time is charged to the account, so its written items wait when the calls spent its minute;
 *   it is not charged to the node's minute. The rules an agent or app added spend the account's
 *   second budget for such rules. On an idle machine one pass is well under a millisecond; the
 *   measurement above is the loaded case.
 * @structure MCP_EGRESS_TEXT · McpEgressInput · McpEgressVerdict · argumentText() · leaveToMcpServer()
 * @usage
 *   const verdict = await leaveToMcpServer({ storage, config }, { caller, ownerInPerson, scopes, server: 'jira', tool: 'create_issue', args });
 *   if (verdict.stopped) return { ok: false, code: verdict.code, message: verdict.message };
 * @version-history
 *   v1.3.0 — 2026-12-14 — The node's and the person's rules run outside the minute budget for a call
 *     that leaves, so filler on a loaded machine or a busy node no longer sends a call unchecked past
 *     them (F-eddbbc17b6, decided 2026-12-14).
 *   v1.2.0 — 2026-12-14 — Rules an agent or app added run on a time budget of their own, so the
 *     calling agent can no longer spend the budget of the node's and the person's rules and send a
 *     call unchecked (secaudit 2026-12, F-eddbbc17b6).
 *   v1.1.0 — 2026-12-05 — The verdict carries the label's name in three languages, the rules' names
 *     and which rule of the classification kept the content (`because`), so a page says a stopped
 *     call in the reader's language without a second read.
 *   v1.0.0 — 2026-12-05 — Initial (wish-mcp-yhdysk-yt-v-l-htev-n-sis-ll-n-tarkistus-ja-vain-luettelo).
 */
import type { Storage, ContentLabelTarget } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { isGEAI, isValidGAII, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { labelById } from './defaults.js';
import { REGEX_TEXT, type RuleHit } from './detect.js';
import { activePolicies, readerFor, readerForAgent, EXCEPTION_HINT, type ContentReader } from './reader.js';
import { higherHit, runRulesByAuthor } from './rule-authors.js';

/** The most text of one call's arguments the rules read. The same ceiling a keyword rule has for a stored item. */
export const MCP_EGRESS_TEXT = 200_000;
/** How far one window of text reaches back into the one before, so a match across the edge is found. */
const WINDOW_OVERLAP = 256;

export interface McpEgressInput {
  /** The exact principal that asked: a GHII, a GAII or a GEAI. */
  caller: string;
  /** True only when the code path proved the caller is the account holder in person. */
  ownerInPerson: boolean;
  /** A hosted app acting under its owner's grant. */
  app?: boolean;
  /** The scopes the calling session holds. */
  scopes: readonly string[];
  /** The server's short name and the tool, never the address. */
  server: string;
  tool: string;
  /** The arguments as they would be sent, after the grant's fixed arguments were applied. */
  args: Record<string, unknown>;
}

export type McpEgressVerdict =
  /**
   * Sent. `label` and `rules` when a rule matched and the classification let the content go;
   * `unchecked` when the rule time budget skipped a rule, so the text was not read with every rule.
   */
  | ({ stopped: false; unchecked?: true } & Partial<McpEgressFound>)
  | ({
    stopped: true;
    /** CLASSIFIED: the classification keeps the content here. CLASSIFICATION_BUSY: the check itself failed. */
    code: 'CLASSIFIED' | 'CLASSIFICATION_BUSY';
    /** For the caller: the reason, the label and the rule's name, never the content. */
    message: string;
    /** Which of the classification's rules kept the content here, for a page that says it in the reader's language. */
    because?: McpEgressBecause;
  } & Partial<McpEgressFound>);

/** What the detection rules found in the arguments: the label and the rules by id, and their names as they were then. */
export interface McpEgressFound {
  label: string;
  /** The label's own name in the three languages the policy keeps. */
  labelName: { fi: string; en: string; es: string };
  rules: string[];
  /** The rules' names as their author wrote them, in the order of `rules`. */
  ruleNames: string[];
}

/** Why leave() kept the content: above the agent's clearance, hidden from AI, only for a model on this machine, or a regulated data domain. */
export type McpEgressBecause = 'clearance' | 'hidden-from-ai' | 'outside-model' | 'regulated';

interface Deps {
  storage: Storage;
  config: Pick<AimeatConfig, 'classificationMode' | 'nodeId'> & { regulatedAiModes?: readonly string[] };
}

/**
 * The text of a call's arguments: every string, number and property name on a line of its own, up to
 * `max` characters. Walked with a list, not by recursion, so the depth of the arguments is no limit.
 */
export function argumentText(args: unknown, max = MCP_EGRESS_TEXT): string {
  const parts: string[] = [];
  let length = 0;
  const pending: unknown[] = [args];
  while (pending.length && length < max) {
    const v = pending.pop();
    if (typeof v === 'string' || typeof v === 'number') {
      const s = String(v);
      parts.push(s);
      length += s.length + 1;
    } else if (Array.isArray(v)) {
      // Reversed, so the list gives the items back in their own order.
      for (const item of [...v].reverse()) pending.push(item);
    } else if (v && typeof v === 'object') {
      for (const [name, value] of Object.entries(v as Record<string, unknown>).reverse()) pending.push(value, name);
    }
  }
  const text = parts.join('\n');
  return text.length > max ? text.slice(0, max) : text;
}

/** The reader the call is decided for, or null for a caller the rule keeps nothing of a personal scope behind for. */
function readerOf(deps: Deps, input: McpEgressInput): ContentReader | null {
  if (input.ownerInPerson || input.app) return null;
  if (isValidGAII(input.caller)) return readerForAgent(deps, input.caller, input.scopes);
  // An ecosystem app, or a credential of the account that is not the person themselves (a personal
  // access token, an unattended run): read as an AI, the way an anonymous reader is read the strictest way.
  return readerFor(deps, {
    sub: input.caller, owner: ownerGhiiOf(input.caller),
    roles: [isGEAI(input.caller) ? 'ecosystem' : 'agent'], scopes: [...input.scopes],
  });
}

/**
 * Which of leave()'s rules kept the content, read from the reason it gave (reader.ts leave(): the
 * clearance, the outside model and the label hidden from AI each have their own sentence; what is
 * left is the regulated data domain's).
 */
function becauseOf(reason: string): McpEgressBecause {
  if (reason.includes('above what this agent may read')) return 'clearance';
  if (reason.includes('only a model on this machine')) return 'outside-model';
  if (reason.includes('no AI may send out')) return 'hidden-from-ai';
  return 'regulated';
}

/**
 * Whether the arguments of one call may go to the attached server. Never throws: a failure of the
 * check itself refuses the call.
 */
export async function leaveToMcpServer(deps: Deps, input: McpEgressInput): Promise<McpEgressVerdict> {
  const busy: McpEgressVerdict = {
    stopped: true, code: 'CLASSIFICATION_BUSY',
    message: `Nothing was sent to "${input.server}": this node could not read the arguments with its classification rules. Try again in a minute.`,
  };
  try {
    const reader = readerOf(deps, input);
    if (!reader) return { stopped: false };
    const scope = ownerGhiiOf(input.caller);
    const policy = (await activePolicies(deps, [scope])).get(scope);
    if (!policy) return { stopped: false };
    const text = argumentText(input.args);
    if (!text.trim()) return { stopped: false };

    const target: ContentLabelTarget = { kind: 'memory', scope, key: `mcp.call.${input.server}.${input.tool}` };
    const top = Math.max(...policy.labels.filter(l => l.status === 'active').map(l => l.rank));
    let hit: RuleHit | null = null;
    let deferred = false;
    for (let at = 0; at < text.length; at += REGEX_TEXT - WINDOW_OVERLAP) {
      // The node's and the person's rules run outside the minute budget; rules an agent or app added
      // keep a budget of their own (rule-authors.ts), so the caller cannot use its own rules to hold the node.
      const run = runRulesByAuthor(policy, target, text.slice(at, at + REGEX_TEXT), { budgetKey: scope, outsideMinute: true });
      deferred ||= run.deferred;
      hit = higherHit(hit, run.hit);
      // Nothing ranks above the most sensitive label, so the rest of the text cannot change the decision.
      if (hit && hit.rank >= top) break;
    }
    // A rule a limit skipped (an added rule's minute, or the item's limit) was not asked: the call
    // goes, and the verdict says so.
    const unchecked = deferred ? { unchecked: true as const } : {};
    if (!hit) return { stopped: false, ...unchecked };

    const found = hit;
    const { left } = await reader.leave([found], () => target,
      { kind: 'external', to: `mcp:${input.server}/${input.tool}` }, { atLeast: h => h.label });
    const nameOfRule = (id: string): string => (policy.rules.find(r => r.id === id)?.name ?? id).slice(0, 80);
    const labelId = left[0]?.label || found.label;
    const label = labelById(policy, labelId);
    const what: McpEgressFound = {
      label: labelId, labelName: label ? { ...label.name } : { fi: labelId, en: labelId, es: labelId },
      rules: found.rules, ruleNames: found.rules.map(nameOfRule),
    };
    if (!left.length) return { stopped: false, ...what, ...unchecked };
    const names = found.rules.slice(0, 3).map(id => `"${nameOfRule(id)}"`).join(', ');
    // The rule's own reason, without the exception it offers for a stored item: these arguments are
    // no item a person can make an exception for.
    const why = left[0]!.reason.replace(` ${EXCEPTION_HINT}`, '');
    return {
      stopped: true, code: 'CLASSIFIED', ...what, because: becauseOf(why),
      message: `Nothing was sent to "${input.server}". The arguments for ${input.tool} hold content ${why} `
        + `What matched: the detection rule ${names}. Leave that content out of the call, or the person makes the call signed in themselves.`,
    };
  } catch (err) {
    logger.warn('classification: the check of a call to an attached MCP server failed; the call is refused', {
      server: input.server, tool: input.tool, caller: input.caller, error: String(err),
    });
    return busy;
  }
}
