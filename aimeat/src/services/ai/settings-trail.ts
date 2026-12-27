/**
 * @file src/services/ai/settings-trail.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account event an applied change to the person's AI settings writes: the routing
 *   (routing.ts setRouting), the model rules (policy-store.ts setOwnerAiPolicy), the roles (roles.ts
 *   setRoles), the image rules (gen-rules-store.ts setOwnerGenRules) and a provider's model
 *   (provider-model.ts setProviderModel).
 *
 *   WHY. An agent proposes such a change and applies it with a confirm token the client holds, so the
 *   owner's confirmation happens in the chat, outside the node. Without a row the person could not
 *   see later that the change was made, when, and by which agent. The row is the existing
 *   `ai_settings_changed` event the budget change writes (routes/ai.ts): `changed` names the setting,
 *   not the values, and `by` names the agent or app when it was not the person in their own session.
 *   A proposal writes nothing; only an applied change does.
 *
 *   A KEY IS A ROW TOO. A key set, removed or confirmed for another address lets an account spend, or
 *   stops it, so every writer of a key calls recordAiKeyChanged: the owner's provider keys and the
 *   agents' (provider-store.ts, services/ai/agent-keys.ts) and the decision model's
 *   (services/decide/settings.ts and providers.ts). The row names the provider and the agent, never the
 *   key or any part of it. routes/openrouter.ts wrote it without a provider; it answers 410 since 4.0.0.
 * @structure AiSettingsChange · recordAiSettingsApplied(storage, ownerGhii, actor, changed) ·
 *   AiKeyChange · recordAiKeyChanged(storage, ownerGhii, change)
 * @usage await recordAiSettingsApplied(storage, gaii, actor.kind === 'agent' ? actor.principal : null, 'routing');
 * @version-history
 *   v1.3.0 — 2026-12-23 — 'allowlist': the apps that may use the AI (services/operator-ai/operator-ai-config.ts).
 *   v1.2.2 — 2026-12-22 — The row of a key names the provider's title when it differs from its id.
 *   v1.2.1 — 2026-12-22 — The decision model's keys write the same row.
 *   v1.2.0 — 2026-12-22 — recordAiKeyChanged, the one row of a key change; 'provider' (added, changed
 *     or removed), 'budget' and 'models' (services/operator-ai/operator-ai-config.ts) join the settings
 *     (security review portion 31, coherence C8).
 *   v1.1.0 — 2026-11-20 — 'provider model': the model of one capability of an owner's provider.
 *   v1.0.0 — 2026-11-19 — Initial (feature audit 2026-11-19, report 2.3).
 */
import type { Storage } from '../../storage/interface.js';
import { recordAccountEvent } from '../account/events.js';

/** Which AI setting changed, as the feed line names it. */
export type AiSettingsChange =
  | 'routing' | 'model rules' | 'roles' | 'image rules' | 'provider model' | 'provider'
  | 'budget' | 'models' | 'budget and models'
  /** The apps that may use the AI, alone or beside the others: the feed reads the names between ", ". */
  | 'allowlist' | `${'budget' | 'models' | 'budget and models'}, allowlist`;

/** What happened to a stored key: set, removed, or confirmed by the owner for the provider's new address. */
export interface AiKeyChange {
  action: 'set' | 'removed' | 'confirmed';
  /** The provider the key is for: a provider id, `decide` for the decision model's TypeSafe key, or
   *  `decide:<id>` for a decision provider of the owner's own (its ids are a list of their own). */
  provider: string;
  /** The provider's title as the person wrote it, which the feed shows instead of the id. */
  title?: string;
  /** The agent whose own key it is; absent, the owner's. */
  agent?: string;
  /** The agent that made the change in the owner's name; absent, the person did. */
  by?: string;
}

/** Write the account event of a key change. Never a key or a value; never throws. */
export async function recordAiKeyChanged(storage: Storage, ownerGhii: string, change: AiKeyChange): Promise<void> {
  const { action, provider, title, agent, by } = change;
  await recordAccountEvent(storage, {
    ownerGhii,
    kind: 'ai_key_changed',
    actorGaii: by ?? ownerGhii,
    link: '/v1/profile?tab=ai',
    data: { action, provider, ...(title && title !== provider ? { title } : {}), ...(agent ? { agent } : {}), ...(by ? { by } : {}) },
  });
}

/**
 * Write the account event of an applied change. `by` is the agent's or app's identity when one
 * applied it, null when the person did in their own session. Never throws (recordAccountEvent logs a
 * failure), and is awaited so the row is there when the caller's answer arrives.
 */
export async function recordAiSettingsApplied(
  storage: Storage, ownerGhii: string, by: string | null, changed: AiSettingsChange,
): Promise<void> {
  await recordAccountEvent(storage, {
    ownerGhii,
    kind: 'ai_settings_changed',
    actorGaii: by ?? ownerGhii,
    link: '/v1/profile?tab=ai',
    data: { changed, ...(by ? { by } : {}) },
  });
}
