/**
 * @file src/services/packages/install/internal/package-update-grants.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's own package update approves what its apps now ask for.
 *
 *   An update whose apps ask for a scope the install was not approved for waits for the owner
 *   (package-upstream-refresh.ts, needs_owner), and the owner applies it with the Update button. That
 *   press is the owner approving the new version, its apps' new permissions included
 *   (`app:<component>:scope:<scope>` among the widened items). The app's grant did not hear of it,
 *   so the app then asked the same owner again (consent_required, reason app_updated) and showed a
 *   sign-in state on a sold place (Corp Home 1.4.2, organism:write, 2026-12-12).
 *
 *   So the scopes the update widened go onto the grant the owner already holds for that app. Only
 *   onto an existing, live grant: an app the owner never opened still asks on its first visit, for
 *   everything at once, as before. Only words of the app grant vocabulary, and only those the
 *   widened items name, so nothing the owner did not just approve is added. The caller calls this
 *   for the owner in person; an agent's update approves no app permission for its owner.
 * @structure appScopesWidened() · grantApprovedAppScopes()
 * @usage await grantApprovedAppScopes(storage, owner, newInstalledComponents, widened);
 * @version-history
 *   v1.0.1 — 2026-12-24 — The words are added over the list that was read (services/scope/list-swap.ts),
 *     so a word the owner takes away at the same moment stays away (security review portion 53).
 *   v1.0.0 — 2026-12-12 — Initial.
 */
import type { Storage } from '../../../../storage/interface.js';
import { isAppGrantable } from '../../../app-record/grant-vocabulary.js';
import { changeScopeList } from '../../../scope/list-swap.js';

/** The installed parts this reads: which component an app is and the name it was registered as. */
type InstalledPart = { componentId: string; type: string; registeredAs?: string | null };

/** What one app's grant received. */
export interface GrantWidening { app: string; added: string[] }

/**
 * The app scopes among an update's widened items, by component id. An item reads
 * `app:<component>:scope:<scope>`; a scope outside the app grant vocabulary is left out.
 */
export function appScopesWidened(widened: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const item of widened) {
    if (!item.startsWith('app:')) continue;
    const at = item.indexOf(':scope:', 4);
    if (at < 0) continue;
    const component = item.slice(4, at);
    const scope = item.slice(at + ':scope:'.length);
    if (!component || !isAppGrantable(scope)) continue;
    const list = out.get(component) ?? [];
    if (!list.includes(scope)) list.push(scope);
    out.set(component, list);
  }
  return out;
}

/**
 * Add the app scopes an owner-applied update widened to the owner's live grant for each such app.
 * Answers what each grant received; an app with no live grant, or one that already holds the words,
 * receives nothing and is not listed.
 */
export async function grantApprovedAppScopes(
  storage: Pick<Storage, 'getAppGrantByOwnerAndApp' | 'getAppGrant' | 'setAppGrantScopesIf'>,
  owner: string, parts: readonly InstalledPart[], widened: readonly string[],
): Promise<GrantWidening[]> {
  const byComponent = appScopesWidened(widened);
  if (byComponent.size === 0) return [];
  const done: GrantWidening[] = [];
  for (const part of parts) {
    if (part.type !== 'app' || !part.registeredAs) continue;
    const scopes = byComponent.get(part.componentId);
    if (!scopes) continue;
    const app = `${owner}/${part.registeredAs}`;
    const grant = await storage.getAppGrantByOwnerAndApp(owner, app);
    if (!grant || grant.revoked) continue;
    const missing = (held: readonly string[]): string[] => scopes.filter(s => !held.includes(s));
    // Written over the words that were read: a word the owner takes away meanwhile is not written back.
    const wrote = await changeScopeList(storage as Storage, { kind: 'app-grant', id: grant.grantId }, grant.scopes, (held) => {
      const added = missing(held);
      return added.length ? [...held, ...added] : null;
    });
    if (wrote) done.push({ app, added: missing(wrote.before) });
  }
  return done;
}
