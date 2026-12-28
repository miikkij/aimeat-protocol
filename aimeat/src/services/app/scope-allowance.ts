/**
 * @file src/services/app/scope-allowance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The scope words an app keeps from 3.x: per app, the words its code was shown to need
 *   for a route the 4.0.0 gates check (services/app/scope-needs.ts) and its sign-in did not ask for,
 *   recorded once at the node's first start as 4.0.x (ruling
 *   decision-4-0-x-olemassa-olevat-agentit-saavat-rest-porttien-uudet-san: what worked on 3.x keeps
 *   working, and nobody edits sixty apps by hand).
 *
 *   ONE MEMORY RECORD PER APP, under the node's own namespace APP_SCOPE_ALLOWANCE_NS and the key
 *   appScopeAllowanceKey(owner/filename), like the design spec (services/app/design-spec.ts). It
 *   holds the words, the words the owner took away, and the evidence for each word.
 *
 *   WHAT IT DOES TO A GRANT. The words count as declared by the app (services/app-record/grant-scopes.ts
 *   narrowToDeclared is called with them, routes/app-grants.ts): a refresh or a silent sign-in no
 *   longer trims them, and the sign-in asks for them beside the app's own declaration. The step that
 *   records an allowance also writes its words onto every live grant of the app, so each grant has
 *   them from its next token.
 *
 *   ONLY APPS THAT EXISTED. An app published for the first time after the step has no allowance; the
 *   publish answer warns about each word its code needs and does not declare
 *   (services/app/artifact-lint.ts). An app that had one keeps it when it is published again, until
 *   the owner takes a word away; once the app declares a word itself, the allowance word changes
 *   nothing.
 *
 *   THE OWNER TAKES A WORD AWAY with aimeat_app_manage { action: "scope_allowance_remove" } or
 *   DELETE /v1/apps/:owner/:filename/scope-allowance?words=...: the word leaves the allowance and is
 *   kept in `removed`, so nothing puts it back. It leaves every live grant of the app too, unless the
 *   app's published version declares it in aimeat-scopes (then the app asks for it itself, and every
 *   grant keeps it) or a grant's own holder added it by hand.
 * @structure (re-exported from app-scope-allowance-store.ts: APP_SCOPE_ALLOWANCE_NS · appScopeAllowanceKey ·
 *   AppScopeAllowance · readAppScopeAllowance · appAllowanceWords · withAllowance) · keepWorkingAppsOnce ·
 *   readScopeAllowanceFor · removeScopeAllowanceFor
 * @usage
 *   const words = await appAllowanceWords(storage, 'alice/notes.html');
 *   const asked = withAllowance(requested, words);
 * @version-history
 *   2026-12-28 — keepWorkingAppsOnce takes `holding`: the word without which the kept use was refused
 *     before too, so an app and a grant without it get nothing (security review portion 86).
 *   2026-12-25 — keepWorkingAppsOnce takes `find`: needs a step reads outside the app's own text, here the
 *     scripts of the extensions it calls (services/scope-keep/caller-scope-keep.ts).
 *   2026-12-26 — keepWorkingAppsOnce takes onKept, called after each app that got words.
 *   2026-12-23 — keepWorkingAppsOnce writes the live grants before the allowance and once more after it:
 *     a start that stopped between the two left the signed-in people without the words, because the next
 *     start skipped the app (change prover, security review portion 33).
 *   2026-12-21 — Removing a word the app's published version declares leaves every grant holding it;
 *     the answer counts the grants changed and kept and says why (`note`). It took the word off every
 *     member, so an app that followed the meaning text answered 403 SCOPE_DENIED to each one
 *     (wish-scope-allowance-remove-vie-sanan-kirjautumisluvista-vaikka-s).
 *   2026-12-17 — Removing a word writes each grant's list through changeScopeList, on the list it read,
 *     so a holder's narrowing meanwhile is kept (security review portion 25, F-ebd7207191).
 *   2026-12-16 — The target asks dev-grant.ts buildTargetFor, the same preamble the design spec, the
 *     freshness read and the structure plan ask (security review portion 23, remark 2).
 *   2026-12-07 — The not-found answer names the app as sent (appNotFoundMessage); `/v1/apps/me/<name>`
 *     reaches here resolved (middleware/app-ref-path.ts; wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   2026-11-20 — Whether a file is an HTML app is isHtmlAppFile (services/app-record/app-ref.ts); no change in behaviour.
 *   2026-10-27 — secaudit2026oct26: keepWorkingAppsOnce leaves a grant its holder narrowed by hand
 *     (scopesFixedAt) as the holder left it and counts it in the change log (narrowed_grants_left);
 *     the holder's next sign-in asks for the words once.
 *   v1.3.0 — 2026-10-21 — keepWorkingAppsOnce takes `rules`: only a word that a call found by one of
 *     those rules needs (services/app-on-done-keep-migration.ts gives ext:invoke for an AI job's
 *     on_done and not for an undeclared extension call).
 *   v1.2.0 — 2026-10-20 — keepWorkingAppsOnce takes `only` and a change-log reason, and adds to an app
 *     that already has an allowance the words it lacks, never one its owner removed
 *     (services/app-storage-read-keep-migration.ts).
 *   v1.1.0 — 2026-10-18 — keepWorkingAppsOnce writes each grant's words on the list that was read
 *     (services/scope-list-swap.ts), so a refresh or an owner's edit meanwhile is kept (check:atomic-writes).
 *   v1.0.0 — 2026-10-13 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { equalAppId } from '../app-record/record-keys.js';
import { buildTargetFor } from '../app-rights/dev-grant.js';
import { changeScopeList } from '../scope/list-swap.js';
import { recordAppAudit } from '../app-audit/audit.js';
import { resolveCortexLib } from '../component-address/versions.js';
import { cortexLibRefs, undeclaredScopeNeeds, type ScopeNeed } from './scope-needs.js';
import { heldOwnerAdded } from '../app-record/grant-scopes.js';
import { parseAppScopes } from '../subdomain/protected-resource.js';
import { emitChange } from '../event-bus.js';
import { done, refuse, type AppOpCaller, type AppOpOutcome } from '../app-record/op-outcome.js';
import {
  APP_SCOPE_ALLOWANCE_SPEC, allowanceAppId, readAppScopeAllowance, writeAppScopeAllowance as writeAllowance,
} from '../app-record/scope-allowance-store.js';
import { appNotFoundMessage, isHtmlAppFile } from '../app-record/app-ref.js';

// The record, its key and the reads the grant routes make live in the leaf app-scope-allowance-store.ts.
export {
  APP_SCOPE_ALLOWANCE_NS, appScopeAllowanceKey, readAppScopeAllowance, appAllowanceWords, withAllowance,
  type AppScopeAllowance,
} from '../app-record/scope-allowance-store.js';
const SPEC = APP_SCOPE_ALLOWANCE_SPEC;
const appIdOf = allowanceAppId;

/** The live grants of one app (any holder). */
async function liveGrantsOf(storage: Storage, appId: string) {
  return (await storage.listAppGrants()).filter(g => !g.revoked && equalAppId(appIdOf(g.app), appId));
}

/** One app the step gave an allowance. */
export interface KeptApp { appId: string; owner: string; name: string; words: string[]; grants: number }

export interface KeepWorkingAppsOptions {
  /** Only these words; every word the code needs when omitted. */
  only?: readonly string[];
  /** The reason written in the app's change log. */
  reason?: string;
  /** Only a word some call found by one of these rules needs (ScopeNeed.rule), not the same word for another call. */
  rules?: readonly string[];
  /**
   * Needs the app's own text does not show, read by the step itself from the app and the cortex libs it
   * loads (services/scope-keep/caller-scope-keep.ts reads the scripts of the extensions the app calls).
   */
  find?: (app: { ownerName: string; filename: string }, sources: ReadonlyArray<{ source: string; text: string }>) => Promise<ScopeNeed[]>;
  /**
   * The word a credential must hold for the use this step keeps: a grant that does not cover it gets
   * nothing, and the app gets the allowance only when its sign-in, its allowance or a live grant covers it.
   * Without that word the call was refused before too, so there is no use to keep.
   */
  holding?: string;
  /** Called after each app that got words, so a step that stops halfway knows them (caller-scope-keep.ts). */
  onKept?: (app: KeptApp) => Promise<void>;
}

/**
 * For every app published before `cutoff` whose code needs a word its sign-in does not ask for:
 * record the allowance, put the words on its live grants, and note it in the app's own change log.
 * An app that already has an allowance gets only the words it lacks, and never a word its owner
 * removed. The callers (services/app/rest-scope-keep-working-migration.ts and
 * services/app/storage-read-keep-migration.ts) decide that this runs once.
 */
export async function keepWorkingAppsOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, cutoff: number, opts: KeepWorkingAppsOptions = {},
): Promise<KeptApp[]> {
  const reason = opts.reason ?? 'kept working from 3.x: its code calls routes that 4.0.0 checks';
  const kept: KeptApp[] = [];
  const libCache = new Map<string, string | null>();
  const libText = async (name: string, file: string): Promise<string | null> => {
    const key = `${name}/${file}`;
    if (!libCache.has(key)) {
      const found = await resolveCortexLib(storage, name, file).catch((err: unknown) => {
        // The lib's calls are then not read; the app's own code still is.
        logger.warn('app scope allowance: a cortex lib could not be read', { lib: key, error: String(err) });
        return null;
      });
      libCache.set(key, found && found.ok ? found.content : null);
    }
    return libCache.get(key) ?? null;
  };
  for (let offset = 0; ; ) {
    const { apps, total } = await storage.listAppsWithContent({ adminView: true, limit: 200, offset, sort: 'newest' });
    for (const app of apps) {
      if (!/html/i.test(app.mimeType ?? '') && !isHtmlAppFile(app.filename)) continue;
      const created = Date.parse(app.createdAt);
      if (!Number.isNaN(created) && created >= cutoff) continue;
      const appId = `${app.ownerName}/${app.filename}`;
      const had = await readAppScopeAllowance(storage, appId);
      const html = Buffer.isBuffer(app.data) ? app.data.toString('utf8') : String(app.data ?? '');
      const libs: Array<{ source: string; text: string }> = [];
      for (const ref of cortexLibRefs(html)) {
        const text = await libText(ref.name, ref.file);
        if (text !== null) libs.push({ source: ref.path, text });
      }
      const found = opts.find ? await opts.find(app, [{ source: 'app', text: html }, ...libs]) : [];
      // A step that only finds needs itself has nothing to give an app it found none for.
      if (opts.find && !found.length) continue;
      const needs = undeclaredScopeNeeds(html, libs, { found });
      const ruled = (n: { rule?: string }) => !opts.rules || (n.rule !== undefined && opts.rules.includes(n.rule));
      const missing = needs.missing.filter(w =>
        (!opts.only || opts.only.includes(w)) && !had?.words.includes(w) && !had?.removed.includes(w)
        && needs.needs.some(n => n.word === w && ruled(n)));
      if (!missing.length) continue;
      const holds = (words: readonly string[]) => !opts.holding || scopeIsCovered(words, opts.holding);
      if (!holds(needs.asks) && !holds(had?.words ?? []) && !(await liveGrantsOf(storage, appId)).some(g => holds(g.scopes))) continue;
      const evidence = (opts.rules ? needs.needs.filter(ruled) : needs.evidence).filter(e => missing.includes(e.word))
        .map(e => ({ word: e.word, source: e.source, evidence: e.evidence.slice(0, 240) }));
      const changedGrants = new Set<string>();
      let narrowedLeft = 0;
      const giveToGrants = async (): Promise<void> => {
        narrowedLeft = 0;
        for (const grant of await liveGrantsOf(storage, appId)) {
          // A grant its holder narrowed by hand (scopesFixedAt) keeps what the holder left it, as the
          // vocabulary migration and the own-app consent treat it; the holder's next sign-in asks for the
          // allowance words once (secaudit2026oct26, keep-step-ignores-grant-scopesFixedAt).
          if (grant.scopesFixedAt) { narrowedLeft++; continue; }
          // Written on the list that was read, so a refresh or the owner's edit meanwhile is kept.
          const changed = await changeScopeList(storage, { kind: 'app-grant', id: grant.grantId }, grant.scopes, held => {
            const add = holds(held) ? missing.filter(w => !held.includes(w)) : [];
            return add.length ? [...held, ...add] : null;
          });
          if (changed) changedGrants.add(grant.grantId);
        }
      };
      // The grants come first: an app with the allowance counts as done at the next start, so a start
      // that stops between the two leaves the app to the next one. They come once more after it, because
      // a refresh before the allowance was written cuts a grant to the words the app asks for.
      await giveToGrants();
      await writeAllowance(storage, {
        spec: SPEC, appId, words: [...(had?.words ?? []), ...missing], removed: had?.removed ?? [],
        evidence: [...(had?.evidence ?? []), ...evidence],
        at: new Date().toISOString(),
      });
      await giveToGrants();
      const grants = changedGrants.size;
      await recordAppAudit(storage, {
        ownerGhii: app.ownerGaii, filename: app.filename, by: `system@${config.nodeId}`, action: 'scope_allowance.kept',
        detail: { words: missing.join(', '), grants, reason, ...(narrowedLeft ? { narrowed_grants_left: narrowedLeft } : {}) },
      });
      kept.push({ appId, owner: app.ownerName, name: app.manifest?.name || app.filename, words: missing, grants });
      await opts.onKept?.(kept[kept.length - 1]!);
    }
    offset += apps.length;
    if (!apps.length || offset >= total) break;
  }
  if (kept.length) emitChange('apps');
  return kept;
}

/** The app this call names, in a bucket the caller may build in, or the refusal. */
async function allowanceTarget(storage: Storage, config: AimeatConfig, caller: AppOpCaller, ref: { owner: string; filename: string }) {
  const t = await buildTargetFor(storage, config, caller, ref);
  if (!t.ok) return refuse(t.status, t.code, t.message);
  const app = await storage.getAppByOwnerName(t.ownerName, ref.filename);
  if (!app) return refuse(404, 'NOT_FOUND', appNotFoundMessage(ref.filename));
  return { ok: true as const, app, appId: `${app.ownerName}/${app.filename}`, delegated: !!t.delegated };
}

const MEANING = 'These are permissions the app kept when this server moved to 4.0: its code calls routes that '
  + '4.0 checks, and its aimeat-scopes declaration does not name them. Every person signed in to the app '
  + 'keeps them. Removing a word takes it off this list and off every signed-in person, unless the app\'s '
  + 'published version declares it in aimeat-scopes: then it leaves only this list, and everybody keeps it, '
  + 'because the app asks for it itself. Declare a word the app needs, then remove it here.';

/** GET .../scope-allowance: the words the app keeps, the ones taken away, and why each was given. */
export async function readScopeAllowanceFor(
  storage: Storage, config: AimeatConfig, caller: AppOpCaller, ref: { owner: string; filename: string },
): Promise<AppOpOutcome> {
  const found = await allowanceTarget(storage, config, caller, ref);
  if (!found.ok) return found;
  const a = await readAppScopeAllowance(storage, found.appId);
  return done({ app: found.appId, words: a?.words ?? [], removed: a?.removed ?? [], evidence: a?.evidence ?? [], at: a?.at ?? null, meaning: a ? MEANING : 'This app keeps no permissions from the move to 4.0.' });
}

/**
 * DELETE .../scope-allowance?words=a,b: the owner takes words away. They leave the allowance and are
 * kept as removed. A word the app's published version declares stays on every grant; any other word
 * leaves every live grant of the app (a word a grant's holder added by hand stays on that grant).
 * The answer counts both. Owner only: a builder is refused.
 */
export async function removeScopeAllowanceFor(
  storage: Storage, config: AimeatConfig, caller: AppOpCaller, ref: { owner: string; filename: string }, rawWords: unknown,
): Promise<AppOpOutcome> {
  const found = await allowanceTarget(storage, config, caller, ref);
  if (!found.ok) return found;
  if (found.delegated) return refuse(403, 'FORBIDDEN', 'Only the app owner removes a permission the app kept.');
  const words = (Array.isArray(rawWords) ? rawWords : String(rawWords ?? '').split(/[\s,]+/))
    .map(w => String(w).trim()).filter(Boolean);
  if (!words.length) return refuse(400, 'INVALID_INPUT', 'words is required: the scopes to remove, for example ext:invoke.');
  const a = await readAppScopeAllowance(storage, found.appId);
  const taking = a ? words.filter(w => a.words.includes(w)) : [];
  if (!a || !taking.length) {
    return refuse(404, 'NOT_FOUND', `The app keeps none of: ${words.join(', ')}. Read the list with scope_allowance.`);
  }
  await writeAllowance(storage, {
    ...a, words: a.words.filter(w => !taking.includes(w)), removed: [...new Set([...a.removed, ...taking])],
  });
  // A word the published version declares in aimeat-scopes is the app's own ask: the sign-in asks for
  // it and a refresh keeps it, so it leaves only the list, never a grant. Taking it off would answer
  // 403 SCOPE_DENIED to every signed-in person until each one approved again.
  const declared = parseAppScopes(appHtml(found.app.data));
  const declaredKept = taking.filter(w => declared.includes(w));
  const stripping = taking.filter(w => !declared.includes(w));
  let grants = 0;
  let kept = 0;
  for (const grant of await liveGrantsOf(storage, found.appId)) {
    if (declaredKept.some(w => grant.scopes.includes(w))) kept++;
    if (!stripping.length) continue;
    const own = heldOwnerAdded(grant);
    // Written on the list that was read, so the holder's own narrowing meanwhile is kept (F-ebd7207191).
    const changed = await changeScopeList(storage, { kind: 'app-grant', id: grant.grantId }, grant.scopes, held => {
      const next = held.filter(s => !stripping.includes(s) || own.includes(s));
      return next.length === held.length ? null : next;
    });
    if (changed) grants++;
  }
  await recordAppAudit(storage, {
    ownerGhii: found.app.ownerGaii, filename: found.app.filename, by: resolveIdentity(caller, config.nodeId),
    action: 'scope_allowance.removed',
    detail: { words: taking.join(', '), grants, ...(declaredKept.length ? { declared_kept: declaredKept.join(', '), grants_kept: kept } : {}) },
  });
  logger.info('app scope allowance: scopes removed by the owner', { app: found.appId, words: taking, grants, declaredKept, kept });
  emitChange('apps');
  return done({
    app: found.appId, removed: taking, words: a.words.filter(w => !taking.includes(w)),
    grants_changed: grants, grants_kept: kept, declared_kept: declaredKept,
    note: removalNote(stripping, grants, declaredKept, kept),
  });
}

function appHtml(data: unknown): string {
  if (typeof data === 'string') return data;
  return data instanceof Uint8Array ? Buffer.from(data).toString('utf8') : String(data ?? '');
}

/** What the removal did to the grants, in one sentence per kind of word. */
function removalNote(stripping: string[], grants: number, declaredKept: string[], kept: number): string {
  const parts: string[] = [];
  if (stripping.length) {
    parts.push(`${stripping.join(', ')} left the list and ${grants} live grant(s) of the app; a scope a holder added by hand stays on that grant.`);
  }
  if (declaredKept.length) {
    parts.push(`${declaredKept.join(', ')} left the list only: the app's published version declares it in aimeat-scopes, `
      + `so ${kept} live grant(s) keep it and sign-in goes on asking for it. To take it away, remove it from aimeat-scopes and publish.`);
  }
  return parts.join(' ');
}
