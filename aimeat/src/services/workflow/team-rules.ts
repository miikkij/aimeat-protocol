/**
 * @file src/services/workflow/team-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a workspace workflow may hold, as pure checks the save runs (store.ts
 *   validateWorkflow). A workspace workflow's step is done by a member the step names, so a step
 *   needs its doer; its checks and writes stay inside the workspace, so every key it names starts
 *   with the workspace's own key root; and it starts by hand, on a schedule or when rows land in its
 *   own workspace. A personal workflow names no doer. Also the fingerprint a member's consent to a
 *   step is bound to: the parts of the step that say what is done in that member's name.
 * @structure teamWhereOf · wsKeyRoot · teamStepErrors · teamKeyErrors · personalStepErrors · consentKindOf · stepFingerprint · consentRounds · consentFingerprint · doerNeedsConsent
 * @usage import { teamStepErrors, consentFingerprint } from './team-rules.js';
 * @version-history
 *   v1.6.0 -- 2026-12-23 -- consentFingerprint: a consent also covers the loops around the step, the feedback records and
 *     the workflow's description an agent gets (security review portion 40, F-a273fb73b7).
 *   v1.5.0 -- 2026-12-12 -- A function step, on the named member's AI with the ai consent (AI functions phase 3).
 *   v1.4.0 -- 2026-12-09 -- A workspace workflow may hold a sub-workflow step, which names no doer (landing L5).
 *   v1.3.0 -- 2026-12-08 -- stepFingerprint covers a step's for_each: a fan-out added or changed asks the member again (L4).
 *   v1.2.0 -- 2026-12-05 -- A group (by.group) is the doer of a question only; an agent step or an ai step that
 *     names one is refused, an escalation to the group already asked is refused, and a personal workflow names no owner.
 *   v1.1.0 -- 2026-12-05 -- teamWhereOf: the rule that reads the two workspace ids, for the routes and the MCP tools alike.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import { createHash } from 'node:crypto';
import { stableStringify } from '../../utils/stable-json.js';
import type { WorkflowDef, WorkflowDefInput, WorkflowStep } from '../../models/workflow-schemas.js';
import { loopRoundLimit, loopsAround } from './internal/loop-validation.js';

export interface TeamWhere { organism: string; ws: string }

const ID_PART = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;

/**
 * The workspace a request or a tool call names: both ids, or neither (null, a personal workflow).
 * One id without the other, or an id that is not an id, is 'invalid'. The REST routes and the MCP
 * tools read the two values with this one rule.
 */
export function teamWhereOf(organism: unknown, ws: unknown): TeamWhere | null | 'invalid' {
  if (organism === undefined && ws === undefined) return null;
  if (typeof organism !== 'string' || typeof ws !== 'string' || !ID_PART.test(organism) || !ID_PART.test(ws)) return 'invalid';
  return { organism, ws };
}

/** The key root of a workspace: every record of it starts with this. */
export const wsKeyRoot = (where: TeamWhere): string => `organism.${where.organism}.w.${where.ws}.`;

type StepIn = WorkflowDefInput['steps'][number];

const kindOf = (step: Pick<StepIn, 'action'>): string => step.action?.kind ?? 'agent';

/** What a member allows when a step is given to them: their agent's work, or their AI account's use. */
export function consentKindOf(step: Pick<WorkflowStep, 'action'>): 'agent' | 'ai' | null {
  const kind = step.action?.kind ?? 'agent';
  // A function step runs on the named member's AI account as an ai step does, so it asks the same consent.
  return kind === 'agent' ? 'agent' : kind === 'ai' || kind === 'function' ? 'ai' : null;
}

/** A question needs no consent: it is put to a person, who answers or does not. */
export const doerNeedsConsent = (step: Pick<WorkflowStep, 'action'>): boolean => consentKindOf(step) !== null;

/**
 * The step rules of a workspace workflow: which kinds of step it holds, that each names its doer,
 * and how it starts.
 */
export function teamStepErrors(input: WorkflowDefInput, where: TeamWhere): string[] {
  const errors: string[] = [];
  for (const step of input.steps) {
    const kind = kindOf(step);
    const at = `step "${step.id}"`;
    // A sub-workflow step runs another workspace workflow, whose own steps name their doers (landing L5).
    if (kind === 'workflow') {
      if (step.by) errors.push(`${at}: a sub-workflow step names no doer: the steps of the workflow it runs name their own`);
      continue;
    }
    // A function step runs an AI function bound to this workspace workflow, on the named member's AI
    // with that member's consent (engine-function-step.ts; ai-functions/reach.ts asks the binding).
    if (kind === 'function') {
      if (!step.by?.owner) errors.push(`${at}: a function step of a workspace workflow names the member whose AI account runs it: by.owner`);
      if (step.action?.kind === 'function' && step.action.input_key) errors.push(`${at}: a function step of a workspace workflow takes its input as \`input\` templated with the run's variables; input_key reads one account's own memory`);
      continue;
    }
    if (kind !== 'agent' && kind !== 'ai' && kind !== 'human-input') {
      errors.push(`${at}: a workspace workflow's step is an agent step, an ai step, a function step, a question to a person or a sub-workflow step; a ${kind} step runs on one account's own installs and belongs in a personal workflow`);
      continue;
    }
    // A group answers a question only: an agent step and an ai step act in one member's name, on that
    // member's consent and agent or AI account, which are personal.
    if ((kind === 'agent' || kind === 'ai') && step.by?.group) {
      errors.push(`${at}: an ${kind} step names one member, by.owner, never a group: the member's consent and their ${kind === 'agent' ? 'agent' : 'AI account'} are personal. Put a question to a group instead`);
      continue;
    }
    if (kind === 'agent') {
      if (!step.by?.owner) errors.push(`${at}: an agent step of a workspace workflow names the member whose agent does it: by.owner`);
      if (Array.isArray(step.agent) || !step.agent) errors.push(`${at}: an agent step of a workspace workflow names one agent`);
      if (!step.offer && !step.success_signal) errors.push(`${at}: an agent step with no offer needs its own success_signal, the check that says the step produced`);
    } else if (kind === 'ai') {
      if (!step.by?.owner) errors.push(`${at}: an ai step of a workspace workflow names the member whose AI account runs and pays the call: by.owner`);
      const op = step.action?.kind === 'ai' ? step.action.op : undefined;
      if (op && op !== 'text') errors.push(`${at}: an ai step of a workspace workflow is a text call; op "${op}" reads or writes one account's own file storage and belongs in a personal workflow`);
    } else {
      if (!step.by) errors.push(`${at}: a question of a workspace workflow names who answers it: by.owner for one member, by.role for whoever holds a role, or by.group for the members of a group`);
      const esc = step.action?.kind === 'human-input' ? step.action.escalate : undefined;
      if (esc && step.by?.owner && esc.to.owner === step.by.owner) errors.push(`${at}: escalate.to is the member the question already goes to`);
      if (esc && step.by?.group && esc.to.group === step.by.group) errors.push(`${at}: escalate.to is the group the question already goes to`);
      if (esc && esc.after_min >= (step.timeout_min ?? 1440)) errors.push(`${at}: escalate.after_min is not before the step's timeout (${step.timeout_min ?? 1440} minutes), so the question would end before it moves`);
    }
  }
  const t = input.trigger;
  if (t.kind === 'ecosystem.event' || (t.kind === 'event' && t.on !== 'workspace.rows')) {
    errors.push('trigger: a workspace workflow starts by hand, on a schedule, or when rows land in a row space of its own workspace (event workspace.rows)');
  }
  if (t.kind === 'event' && t.on === 'workspace.rows' && (t.match.organism !== where.organism || t.match.workspace !== where.ws)) {
    errors.push('trigger: a workspace workflow listens to the rows of its own workspace; match.organism and match.workspace are that workspace\'s ids');
  }
  if (input.fresh) errors.push('fresh: a workspace workflow does not delete the records its steps produced; they are the workspace\'s records');
  return errors;
}

/** Every key a workspace workflow's checks and writes name is a key of its own workspace. */
export function teamKeyErrors(keys: ReadonlyArray<{ step: string; key: string }>, where: TeamWhere): string[] {
  const root = wsKeyRoot(where);
  const errors: string[] = [];
  for (const { step, key } of keys) {
    if (!key.startsWith(root)) {
      errors.push(`step "${step}": "${key}" is outside the workspace. A workspace workflow reads and writes the workspace's own records, whose keys start with ${root}`);
    }
  }
  return errors;
}

/** A personal workflow's steps are the owner's own, so none names a doer. */
export function personalStepErrors(input: WorkflowDefInput): string[] {
  const errors: string[] = [];
  if (input.owner) errors.push('owner names the member who answers for a workspace workflow; a personal workflow is your own');
  for (const step of input.steps) {
    if (step.by) errors.push(`step "${step.id}": by names who does a step of a workspace workflow; a personal workflow's steps are your own`);
    if (step.action?.kind === 'human-input' && step.action.escalate) {
      errors.push(`step "${step.id}": escalate moves a question to another member of a workspace workflow; a personal workflow's question is yours`);
    }
  }
  return errors;
}

/**
 * What a member's consent to a step is bound to. It covers what is done in the member's name: the
 * agent and the offer or the model call, the instruction, and the checks that name what is read and
 * written. A published version that changes any of these asks the member again; a change to a
 * retry or a timeout does not.
 */
export function stepFingerprint(step: WorkflowStep): string {
  const material = {
    by: step.by ?? null,
    agent: step.agent ?? null,
    offer: step.offer ?? null,
    action: step.action ?? null,
    description: step.description,
    success_signal: step.success_signal ?? null,
    required_to_function: step.required_to_function ?? null,
    // A fan-out does the step once per item in the member's name: a new or changed one asks again.
    // Absent, the material is as before, so a consent to a step without one stays valid.
    ...(step.for_each ? { for_each: step.for_each } : {}),
  };
  return createHash('sha256').update(stableStringify(material)).digest('hex').slice(0, 32);
}

/** The most times the loops around a step run it in one run; 1 outside every loop. */
export const consentRounds = (def: Pick<WorkflowDef, 'steps' | 'loops'>, step: Pick<WorkflowStep, 'id'>): number =>
  loopsAround(def, step.id).reduce((p, l) => p * loopRoundLimit(l), 1);

/**
 * What a member's consent to a step of this definition is bound to: the step (stepFingerprint) and what the
 * definition around it changes in the member's name. That is how often the loops around the step run it, the
 * feedback records the step is pointed to, and for an agent step the workflow's description, which the agent gets
 * as the task's description. Written as `<step>.<around>`; a consent stored before 2026-12-23 has the first part
 * only (team-consent.ts coversStep).
 */
export function consentFingerprint(def: Pick<WorkflowDef, 'steps' | 'loops' | 'description'>, step: WorkflowStep): string {
  const loops = loopsAround(def, step.id).map(l => ({ rounds: loopRoundLimit(l), feedback_key: l.feedback_key ?? null }));
  const around = {
    ...(loops.length ? { loops } : {}),
    ...(step.feedback_key ? { feedback_key: step.feedback_key } : {}),
    ...(consentKindOf(step) === 'agent' && def.description ? { workflow: def.description } : {}),
  };
  return `${stepFingerprint(step)}.${Object.keys(around).length ? createHash('sha256').update(stableStringify(around)).digest('hex').slice(0, 16) : '0'}`;
}
