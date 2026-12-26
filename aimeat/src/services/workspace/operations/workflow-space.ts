/**
 * @file src/services/workspace/operations/workflow-space.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one record space of a workspace whose records are not plain records: a workspace
 *   workflow's definition (namespace `shared.workflows`). A draft of one is written like any draft,
 *   but its publish, its delete and its reopening change what runs: the workflow service validates
 *   the definition, installs the published version in the engine, asks the members its steps name
 *   for their consent and removes the installed copy with the record (services/workflow/team-store.ts).
 *   The generic workspace operations do none of that, so each of them refuses a record of this
 *   space and names the workflow route and tool that do the same act whole. The workflow service
 *   passes `viaWorkflows` on its own calls.
 *
 *   THE KEY DECIDES, NOT THE NAMESPACE STRING. A record id may hold dots, so namespace `shared` with
 *   id `workflows.x` builds the key of workflow `x`. The refusal reads the namespace and the id
 *   together, and a batch asks it with the key of every record (workflowKeyRefusal).
 * @structure WORKFLOWS_NAMESPACE · inWorkflowSpace(namespace, id?) · workflowSpaceRefusal(namespace, act, id?) ·
 *   workflowKeyRefusal(key, act, id?)
 * @usage const held = workflowSpaceRefusal(namespace, 'publish', id); if (held) return held;
 * @version-history
 *   2026-12-13 -- The refusal decides on the namespace and the id together, and workflowKeyRefusal on a
 *     whole key: a namespace above the workflow space with a dotted id published or deleted a workflow
 *     record past the workflow service (security audit 2026-12-13, F-ea534ebb98).
 *   v1.0.0 -- 2026-12-05 -- Initial: a generic publish of a workflow draft published the record and started nothing.
 */
import { refuse, type WorkspaceOpRefusal } from '../ops-caller.js';

/** The namespace of the record space that holds a workspace's workflow definitions. */
export const WORKFLOWS_NAMESPACE = 'shared.workflows';

const HOW: Record<'publish' | 'delete' | 'reopen', string> = {
  publish: 'Publish it with POST /v1/workflows/{id}/publish?organism=&ws= (tool aimeat_workflow_publish): that publishes the record, starts the workflow and asks the members its steps name for their consent.',
  delete: 'Delete it with DELETE /v1/workflows/{id}?organism=&ws= (tool aimeat_workflow_delete with organism_id and ws): that removes the record and the running workflow together.',
  reopen: 'Change it with PUT /v1/workflows/{id}?organism=&ws= (tool aimeat_workflow_save with organism_id and ws): that saves a new draft beside the published version, which keeps running until the draft is published.',
};

/**
 * True when the record `id` of `namespace` (or the namespace alone, without an id) lies in the
 * workflow space: the two joined are the space's namespace or continue it.
 */
export function inWorkflowSpace(namespace: string, id?: string): boolean {
  const whole = id ? `${namespace}.${id}` : namespace;
  return whole === WORKFLOWS_NAMESPACE || whole.startsWith(`${WORKFLOWS_NAMESPACE}.`);
}

const refusalFor = (act: 'publish' | 'delete' | 'reopen', id?: string): WorkspaceOpRefusal =>
  refuse(409, 'WORKFLOW_SPACE', `${id ? `"${id}"` : 'This record'} is a workspace workflow, and this operation would leave what runs out of step with it. ${HOW[act]}`);

/**
 * The refusal a generic workspace operation answers for a record of the workflow space, or null for
 * any other space. 409: the request is well formed, and the record's kind is what stops it.
 */
export function workflowSpaceRefusal(namespace: string, act: 'publish' | 'delete' | 'reopen', id?: string): WorkspaceOpRefusal | null {
  return inWorkflowSpace(namespace, id) ? refusalFor(act, id) : null;
}

/**
 * The same refusal for a whole memory key (`organism.<org>.w.<ws>.<rest>`), read after the workspace
 * root, so a ws or a namespace with dots in it cannot move the key out of the test. Null for a key
 * outside any workspace.
 */
export function workflowKeyRefusal(key: string, act: 'publish' | 'delete' | 'reopen', id?: string): WorkspaceOpRefusal | null {
  const rest = /^organism\.[^.]+\.w\.[^.]+\.(.+)$/.exec(key)?.[1];
  return rest && inWorkflowSpace(rest) ? refusalFor(act, id) : null;
}
