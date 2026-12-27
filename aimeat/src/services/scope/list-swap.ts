/**
 * @file src/services/scope/list-swap.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Change one agent's, ecosystem app's or app grant's scope list without losing a word
 *   another writer put there meanwhile. The boot steps read every principal, computed the words to add
 *   and wrote the whole list back, so two steps (or two node processes) writing one principal at once,
 *   or an owner's edit landing between a step's read and its write, lost one side's words. Here the
 *   write is conditional on the list that was read (storage setAgentScopesIf, setEcosystemAppScopesIf,
 *   setAppGrantScopesIf: one conditional UPDATE, since these rows carry no version column); on a
 *   conflict the principal is read again and the change is worked out again from what is stored now.
 *   A storage without the conditional method writes as before.
 *   changeAppGrant is the same write for a request that changes an app grant's words together with its
 *   other fields (the grant routes, routes/app-grants.ts and app-grants-manage.ts).
 * @structure ScopeListTarget · changeScopeList(storage, target, listed, change) · AppGrantDecision ·
 *   changeAppGrant(storage, read, decide)
 * @usage
 *   const next = await changeScopeList(storage, { kind: 'agent', id: agent.gaii }, agent.defaultScopes,
 *     held => { const missing = wordsFor(held); return missing.length ? [...held, ...missing] : null; });
 * @version-history
 *   2026-12-25 — A personal access token's list (setPatScopesIf), for services/scope-keep/caller-scope-keep.ts.
 *   2026-12-24 — changeAppGrant: a sign-in, a refresh and the owner's narrowing decide again when the
 *     grant changed under them (security review portion 53, F-008447ee23).
 *   2026-11-04 — No unconditional update for a storage without the conditional scope writes: all
 *     three are required on Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.0.0 — 2026-10-18 — Initial (check:atomic-writes, the boot migration sites).
 */
import type { AppGrantRecord, Storage } from '../../storage/interface.js';
import type { AppGrantScopeWrite } from '../../storage/repositories/app-grant.repository.js';
import { CAS_ATTEMPTS, casPause } from '../record-cas.js';

/** Whose list: an agent by GAII, an ecosystem app by GEAI, an app grant by grant id, a personal access token by its id. */
export interface ScopeListTarget { kind: 'agent' | 'ecosystem-app' | 'app-grant' | 'access-token'; id: string }

/** The principal's stored list, read again after a conflict; undefined when it is gone or has no list. */
async function readList(storage: Storage, t: ScopeListTarget): Promise<readonly string[] | undefined> {
  if (t.kind === 'agent') return (await storage.getAgent(t.id))?.defaultScopes;
  if (t.kind === 'ecosystem-app') return (await storage.getEcosystemApp(t.id))?.scopes;
  if (t.kind === 'access-token') {
    const pat = await storage.getPatById(t.id);
    return pat && !pat.revoked ? pat.scopes : undefined;
  }
  const grant = await storage.getAppGrant(t.id);
  return grant && !grant.revoked ? grant.scopes : undefined;
}

/** Write `next` if the stored list is still `held`; true when written. */
async function swap(storage: Storage, t: ScopeListTarget, held: readonly string[], next: string[]): Promise<boolean> {
  if (t.kind === 'agent') return storage.setAgentScopesIf(t.id, held, next);
  if (t.kind === 'ecosystem-app') return storage.setEcosystemAppScopesIf(t.id, held, next);
  if (t.kind === 'access-token') return storage.setPatScopesIf(t.id, held, next);
  return storage.setAppGrantScopesIf(t.id, held, next);
}

/**
 * Apply `change` to the principal's scope list, starting from `listed` (the list the caller already
 * read), and write the result only over that same list. `change` answers the new list, or null to write
 * nothing; it may run more than once, so it depends only on the list it is given. Answers
 * `{ before, after }` for the list that was written, or null when nothing was written (no change, no
 * list, or the principal is gone).
 */
export async function changeScopeList(
  storage: Storage, target: ScopeListTarget, listed: readonly string[] | null | undefined,
  change: (held: readonly string[]) => string[] | null,
): Promise<{ before: readonly string[]; after: string[] } | null> {
  let held = listed;
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    if (!Array.isArray(held)) return null;
    const next = change(held);
    if (!next) return null;
    if (await swap(storage, target, held, next)) return { before: held, after: next };
    held = await readList(storage, target);
  }
  throw new Error(`${target.kind} ${target.id}: its scope list changed under every one of ${CAS_ATTEMPTS} attempts; the next start tries again`);
}

/**
 * What one decision about an app grant answers: words to write with what changes beside them (`create`
 * is the whole record, for a decision made on no grant), or a stop that writes nothing.
 */
export type AppGrantDecision<T> = { scopes: string[]; also: AppGrantScopeWrite; create?: AppGrantRecord; answer: T } | { stop: T };

/**
 * One request's change of an app grant: `read` the grant, `decide` on it, and write only over the words
 * that were read, in one statement with the refresh token, the owner's stamp and the words the owner
 * added. When the owner, a sign-in or a refresh wrote meanwhile, the grant is read again and the whole
 * decision is made again, as if the request had come a moment later: a word the owner took away is not
 * written back, and a revoked grant is read as `read` answers it then. On no grant, `decide` stops or
 * creates one; the unique index of one live grant per person and app makes a second creation at the same
 * moment a conflict, read again like any other. Answers what the decision that held answered (security
 * review portion 53, F-008447ee23).
 */
export async function changeAppGrant<T>(
  storage: Pick<Storage, 'setAppGrantScopesIf' | 'createAppGrant'>, read: () => Promise<AppGrantRecord | null>,
  decide: (grant: AppGrantRecord | null) => AppGrantDecision<T> | Promise<AppGrantDecision<T>>,
): Promise<T> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const grant = await read();
    const d = await decide(grant);
    if ('stop' in d) return d.stop;
    if (grant) {
      if (await storage.setAppGrantScopesIf(grant.grantId, grant.scopes, d.scopes, d.also)) return d.answer;
    } else {
      if (!d.create) throw new Error('A decision on no app grant has to stop or create one');
      try {
        await storage.createAppGrant(d.create);
        return d.answer;
      } catch (err) {
        if (!await read()) throw err; // a storage failure, not a second creation at the same moment
      }
    }
    await casPause(attempt);
  }
  throw new Error(`An app grant changed under every one of ${CAS_ATTEMPTS} attempts`);
}
