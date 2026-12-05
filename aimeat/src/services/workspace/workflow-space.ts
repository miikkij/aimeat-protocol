/**
 * @file src/services/workspace/workflow-space.ts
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
 * @structure WORKFLOWS_NAMESPACE · workflowSpaceRefusal(namespace, act, id?)
 * @usage const held = workflowSpaceRefusal(namespace, 'publish', id); if (held) return held;
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Initial: a generic publish of a workflow draft published the record and started nothing.
 */
import { refuse, type WorkspaceOpRefusal } from './ops-caller.js';

/** The namespace of the record space that holds a workspace's workflow definitions. */
export const WORKFLOWS_NAMESPACE = 'shared.workflows';

const HOW: Record<'publish' | 'delete' | 'reopen', string> = {
  publish: 'Publish it with POST /v1/workflows/{id}/publish?organism=&ws= (tool aimeat_workflow_publish): that publishes the record, starts the workflow and asks the members its steps name for their consent.',
  delete: 'Delete it with DELETE /v1/workflows/{id}?organism=&ws= (tool aimeat_workflow_delete with organism_id and ws): that removes the record and the running workflow together.',
  reopen: 'Change it with PUT /v1/workflows/{id}?organism=&ws= (tool aimeat_workflow_save with organism_id and ws): that saves a new draft beside the published version, which keeps running until the draft is published.',
};

/**
 * The refusal a generic workspace operation answers for a record of the workflow space, or null for
 * any other space. 409: the request is well formed, and the record's kind is what stops it.
 */
export function workflowSpaceRefusal(namespace: string, act: 'publish' | 'delete' | 'reopen', id?: string): WorkspaceOpRefusal | null {
  if (namespace !== WORKFLOWS_NAMESPACE) return null;
  return refuse(409, 'WORKFLOW_SPACE', `${id ? `"${id}"` : 'This record'} is a workspace workflow, and this operation would leave what runs out of step with it. ${HOW[act]}`);
}
