/**
 * @file src/services/notebook/place-names-scope.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permission an agent, an app or an ecosystem app needs before the notebook AI calls
 *   (POST /v1/librarian/classify, /plan, /distribute) put the names of the person's organisms,
 *   workspaces, document spaces and documents in the prompt and in the answer: organism:read, the word
 *   the organism lists ask, and the once-per-node step that keeps the ones that were here before.
 *
 *   WHY. The three calls ask ai:use, which says the person's AI may be used. The placement list they
 *   answer with is what GET /v1/organisms answers on organism:read, so a caller allowed the AI alone
 *   read the names it was not allowed to list (security review U4-4; Jouni, 2026-12-26). The person in
 *   person and a visitor are not asked.
 *
 *   WITHOUT THE WORD the call runs as before on the note alone: the list is empty, and the answer says
 *   which permission would fill it. Nothing is refused, because the caller may use the AI.
 *
 *   WHO KEEPS THE NAMES. A credential made before the step: an agent, an ecosystem app, an app grant or a
 *   personal access token is compared by its own record's creation time, never by its name, so a new one
 *   under an earlier name is new and is asked. No word is added to any of them.
 *
 *   WHEN. Once, under `system@<nodeId>` (services/once-only-step.ts), awaited before the node serves
 *   (server-bootstrap/once-only-keep-steps.ts).
 * @structure PLACE_NAMES_WORD · PLACE_NAMES_KEEP_KEY · keepPlaceNameReadersOnce · placeNamesView
 * @usage
 *   const { withoutPlaces, answer } = await placeNamesView({ storage, config }, req.auth);
 *   const result = await classifyNote(storage, config, { ...opts, withoutPlaces });
 *   res.json(success(config.nodeId, { ...result, ...answer }));
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U4-4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { credentialKind, type CredentialFacts } from '../caller-facts.js';
import { claimOnceOnlyStep, keptBefore, madeBefore } from '../once-only-step.js';
import { serviceAsk } from '../permission-ask.js';

/** The permission, as the consent page names it. */
export const PLACE_NAMES_WORD = 'organism:read';
/** The record under `system@<nodeId>` that holds the time the question began. */
export const PLACE_NAMES_KEEP_KEY = 'migrations.notebook-place-names-scope-keep';

/** The token facts the question reads. */
export interface PlaceNamesAuth extends CredentialFacts {
  sub: string;
  scopes?: readonly string[];
  /** The id of the app grant the token was minted from. */
  app_grant?: string;
  /** The id of the personal access token the credential was made from. */
  pat?: string;
}

/** What the call does about the place names, and what its answer says about the ones left out. */
export interface PlaceNamesView {
  withoutPlaces: boolean;
  answer: { note?: string; required_scope?: string };
}

const WITH_PLACES: PlaceNamesView = { withoutPlaces: false, answer: {} };

/** Record when the notebook AI calls began to ask the permission, once per node. */
export async function keepPlaceNameReadersOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, opts: { existedBefore?: string } = {},
): Promise<{ ran: boolean }> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, PLACE_NAMES_KEEP_KEY);
  if (!claim) return { ran: false };
  try {
    await claim.finish({ at: new Date(keptBefore(claim, opts.existedBefore)).toISOString(), word: PLACE_NAMES_WORD });
  } catch (err) {
    await claim.release();
    throw err;
  }
  return { ran: true };
}

/** Does this caller's call work over the person's place names? */
export async function placeNamesView(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'> }, auth: PlaceNamesAuth,
): Promise<PlaceNamesView> {
  const kind = credentialKind(auth);
  if (kind !== 'app' && kind !== 'agent' && kind !== 'ecosystem') return WITH_PLACES;
  if (scopeIsCovered([...(auth.scopes ?? [])], PLACE_NAMES_WORD)) return WITH_PLACES;
  const kept = await madeBeforeTheQuestion(deps, kind, auth).catch((err: unknown) => {
    logger.warn('notebook places: the keep record could not be read; the caller is asked for the permission', { error: String(err) });
    return false;
  });
  if (kept) return WITH_PLACES;
  const ask = kind === 'agent' && !auth.pat ? serviceAsk(auth.sub, [PLACE_NAMES_WORD], deps.config.baseUrl) : null;
  return {
    withoutPlaces: true,
    answer: {
      note: `The person's organisms and workspaces were left out: listing them needs the permission ${PLACE_NAMES_WORD}. ${ask?.text ?? 'The person who uses this app allows it there.'}`,
      required_scope: PLACE_NAMES_WORD,
    },
  };
}

/** Was the record behind this credential made before the question began? */
async function madeBeforeTheQuestion(
  { storage, config }: { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> },
  kind: 'app' | 'agent' | 'ecosystem', auth: PlaceNamesAuth,
): Promise<boolean> {
  const value = (await storage.getMemory(`system@${config.nodeId}`, PLACE_NAMES_KEEP_KEY))?.value as { at?: unknown } | undefined;
  const at = typeof value?.at === 'string' ? Date.parse(value.at) : NaN;
  if (Number.isNaN(at)) return false;
  // A token of an agent's own is asked by its own time too: a new one is a new permission.
  if (auth.pat) {
    const pat = await storage.getPatById(auth.pat);
    return !!pat && madeBefore(pat.createdAt, at);
  }
  if (kind === 'ecosystem') {
    const eco = await storage.getEcosystemApp(auth.sub);
    return !!eco && madeBefore(eco.createdAt, at);
  }
  if (kind === 'app') {
    const grant = auth.app_grant ? await storage.getAppGrant(auth.app_grant) : null;
    return !!grant && !grant.revoked && madeBefore(grant.createdAt, at);
  }
  const agent = await storage.getAgent(auth.sub);
  return !!agent && madeBefore(agent.createdAt, at);
}
