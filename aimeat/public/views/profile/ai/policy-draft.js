/**
 * @file public/views/profile/ai/policy-draft.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the AI models page edits of the model policy, and what it sends back. The page
 *   shows the mode, the list and whose calls it covers. The lists for single apps and agents are set in
 *   a chat and are not shown, so the draft keeps them as read and the save sends them back, with the
 *   time the policy it read was saved: a save over a policy that changed meanwhile is refused
 *   (409 VERSION_CONFLICT, services/ai/policy-store.ts) instead of replacing it.
 * @structure policyDraftOf(policy) · policyBase(policy) · policyModels(draft) · policyBody(draft)
 * @usage
 *   setPolicyDraft(policyDraftOf(policy));
 *   await apiPut('/v1/ai/policy', policyBody(policyDraft));
 * @version-history
 *   v1.0.0 — 2026-12-22 — Moved out of use-providers.js; the save keeps the per-app and per-agent lists,
 *     which it removed until now (security review portion 31).
 */

/** The part of the policy the page does not edit, as it was read. */
export const policyBase = (policy) => ({ apps: policy?.apps || {}, agents: policy?.agents || {}, updatedAt: policy?.updatedAt ?? null });

/** The editor's draft of the policy GET /v1/ai/policy answered. */
export const policyDraftOf = (policy) => ({
  mode: policy?.mode || 'open',
  allow: (policy?.allow || []).join('\n'),
  appliesTo: { owner: true, chat: true, agents: true, apps: true, ...(policy?.appliesTo || {}) },
  base: policyBase(policy),
});

/** The model references the person wrote, one per line or with commas. */
export const policyModels = (draft) => draft.allow.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);

/** The body of PUT /v1/ai/policy. */
export const policyBody = (draft) => ({
  policy: {
    mode: draft.mode,
    ...(draft.mode === 'custom' ? { allow: policyModels(draft) } : {}),
    appliesTo: draft.appliesTo,
    apps: draft.base.apps,
    agents: draft.base.agents,
  },
  if_updated_at: draft.base.updatedAt,
});
