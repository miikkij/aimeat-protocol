/**
 * @file src/services/classification/permission-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the permission to use AI on an organism's material (ai-permission-record/record.ts)
 *   holds back, asked by the one classification reader (reader.ts) for whatever its label let through.
 *
 *   - barred(): what an AI reads or sends out. A person on their own screen is never asked about: the
 *     permission is about AI. An anonymous reader is read as an AI, because nothing says who is behind
 *     it, so an open link shows nothing while the permission is none, local or named.
 *   - use(): content on its way to a model through this node, whoever asked, an app and a scheduled run
 *     included. The model decides: a local model, a model whose reference names a program of the rule
 *     ("anthropic" in `openrouter:anthropic/…`), or any model this node calls under `approved`.
 *
 *   WHAT THE NODE KNOWS OF AN AI. The program name an agent states about itself, or an ecosystem app's
 *   own name. A program that states another's name passes, so this keeps ordinary use to the permission
 *   and stops no deliberate forger. The server learns no country either.
 *
 *   NAMES STAY. The organism and its workspaces are not material (kinds organism and workspace), so an AI
 *   can say what it may not read and whom to ask.
 *
 *   THE LOG. One audit row per minute, place and program with a count: which AI programs were given the
 *   material and which were not, and never which member's. Label `permission:<allow>`.
 *
 *   COST. A reader asks once per organism it meets; content outside an organism asks nothing.
 * @structure PermissionGateDeps · PermissionReader · PermissionGate · permissionGate · programOfAgent ·
 *   PERMISSION_LABEL · LOG_KEY · placeKey
 * @usage const gate = permissionGate(deps, who, external); const why = await gate.barred(targets);
 * @version-history
 *   v1.2.0 — 2026-12-29 — barred() takes `asking`: the answer alone, with no log row and no notice.
 *   v1.1.0 — 2026-12-28 — modelRule(): the models the rules in force let have the content, for a call that says
 *     which models may answer it (ai-record/models-of-call.ts). barred() tells of every place that kept
 *     something back, not of the first one only (security review portion 89).
 *   v1.0.0 — 2026-12-24 — Initial (wish-asiakkaan-lupa-ohjaa-teko-ly).
 */
import type { Storage, ContentLabelTarget } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { isGEAI, isValidGAII, parseGaiiLoose } from '../../utils/gaii.js';
import { BARRED_NOTICES, noteBarredByPermission } from '../../utils/request-context.js';
import { programApproved } from '../ai-tools-inventory/approved-clients.js';
import { programIdOf } from '../ai-tools-inventory/program-id.js';
import { namesProgram, readAiPermission, ruleAt, type AiPermissionRecord, type LiveRule } from '../ai-permission-record/record.js';
import { barredText, whyBarred, type Barred } from '../ai-permission-record/words.js';
import { organismOwners } from '../place/owners.js';
import { recordClassificationAudit } from './audit.js';
import { containersOf } from './containers.js';
import { isLocalModelRef, type ExternalAiCheck } from './external-ai.js';
import { scopeOrganism } from './policy.js';
import type { ReaderKind } from './reader-kind.js';

export interface PermissionGateDeps {
  storage: Storage;
  config: Pick<AimeatConfig, 'nodeId'> & Partial<Pick<AimeatConfig, 'approvedClients' | 'approvedClientList'>>;
}

/** The reader as the gate needs it. `account` is its account on this node, or null. */
export interface PermissionReader { kind: ReaderKind | 'system'; principal: string; account: string | null }

export interface PermissionGate {
  /** For each target, why the reader does not get it, or null. `asking`: nothing is served, so nothing is logged or told. */
  barred(targets: ReadonlyArray<ContentLabelTarget | null>, opts?: { asking?: boolean }): Promise<Array<string | null>>;
  /** Which models the content may go to, or null when no rule in force here depends on the model. */
  modelRule(targets: ReadonlyArray<ContentLabelTarget | null>): Promise<((model: string) => boolean) | null>;
  /** Whether the call may go to the model. `accept` writes the log of a call every check let through. */
  use(targets: ReadonlyArray<ContentLabelTarget | null>, use: { capability: string; model?: string }): Promise<{ refusal: string | null; accept(): void }>;
}

export const PERMISSION_LABEL = 'permission:';
export const LOG_KEY = 'ai-permission:';
/** The key of a log row: the workspace, or the organism outside its workspaces. No record is named. */
export const placeKey = (ws: string | null): string => `${LOG_KEY}${ws ?? '*'}`;
/** What the log calls a reader that states no program. */
const ANY_PROGRAM = 'unknown';

/** The program an agent states: the client its MCP session named, else the platform it reported. '' for none. */
export function programOfAgent(agent: { mcpClient?: string | null; platform?: string } | null | undefined): string {
  if (!agent) return '';
  return programIdOf((agent.mcpClient && agent.mcpClient !== 'unknown' ? agent.mcpClient : '') || agent.platform || '');
}

interface Hit { target: ContentLabelTarget; org: string; ws: string | null; live: LiveRule }

/** The place a rule is asked for: the organism, or one workspace of it. */
const placeOf = (h: Hit): string => `${h.org}\u0000${h.ws ?? ''}`;

/** Why a rule keeps content from this model (`<provider type>:<model>`), or null. No model named is no local and no named one. */
function modelBarred({ allow, ended, rule }: LiveRule, model: string | undefined): Barred | null {
  if (allow === 'none') return ended ? 'ended' : 'none';
  if (isLocalModelRef(model) || allow === 'approved') return null;
  if (allow === 'local') return 'local';
  const parts = (model ?? '').split(/[:/]/).map(programIdOf).filter(Boolean);
  return parts.some(p => rule.programs.includes(p)) ? null : 'named';
}

export function permissionGate(deps: PermissionGateDeps, who: PermissionReader, external: ExternalAiCheck): PermissionGate {
  const records = new Map<string, Promise<AiPermissionRecord>>();
  const recordOf = (org: string) => {
    const known = records.get(org);
    if (known) return known;
    const read = readAiPermission(deps.storage, org);
    records.set(org, read);
    return read;
  };
  let program: Promise<string> | null = null;
  const programOf = () => (program ??= (async () => {
    if (isGEAI(who.principal)) return programIdOf(parseGaiiLoose(who.principal).agent ?? '');
    return isValidGAII(who.principal) ? programOfAgent(await deps.storage.getAgent(who.principal)) : '';
  })());

  /** The rule in force for each target, with no read for content outside an organism. */
  async function hits(targets: ReadonlyArray<ContentLabelTarget | null>): Promise<Array<Hit | null>> {
    return Promise.all(targets.map(async (target): Promise<Hit | null> => {
      const org = target && target.kind !== 'organism' && target.kind !== 'workspace' ? scopeOrganism(target.scope) : null;
      if (!target || !org) return null;
      const ws = containersOf(target).find(c => c.from === 'workspace')?.target.key ?? null;
      const live = ruleAt(await recordOf(org), ws);
      return live ? { target, org, ws, live } : null;
    }));
  }

  function log(rows: readonly Hit[], action: 'shown' | 'used' | 'refused', reader: string, purpose: string): void {
    const groups = new Map<string, Hit[]>();
    for (const h of rows) groups.set(placeOf(h), [...(groups.get(placeOf(h)) ?? []), h]);
    for (const list of groups.values()) {
      const h = list[0]!;
      recordClassificationAudit({
        scope: h.target.scope, ownerGaii: null, kind: 'memory', key: placeKey(h.ws), label: `${PERMISSION_LABEL}${h.live.allow}`,
        reader, readerKind: who.kind, action, purpose, count: list.length,
      });
    }
  }

  /** Tell a member's AI what was left out and whom to ask. Anybody else learns nothing of the permission. */
  async function notice(h: Hit, why: string): Promise<boolean> {
    if (!who.account || (await deps.storage.getMembership(h.org, who.account))?.status !== 'active') return false;
    const organism = await deps.storage.getOrganism(h.org);
    if (!organism) return false;
    noteBarredByPermission({ organism_id: h.org, ...(h.ws ? { ws: h.ws } : {}), says: barredText(why, organismOwners(organism)) });
    return true;
  }

  return {
    async barred(targets, opts) {
      const out: Array<string | null> = targets.map(() => null);
      if (who.kind !== 'ai' && who.kind !== 'anonymous') return out;
      const found = await hits(targets);
      if (!found.some(Boolean)) return out;
      const outside = await external.isOutside();
      const name = await programOf();
      const reasonOf = ({ allow, ended, rule }: LiveRule): Barred | null => {
        if (allow === 'none') return ended ? 'ended' : 'none';
        if (!outside) return null;
        if (allow === 'local') return 'local';
        if (allow === 'named') return namesProgram(rule.programs, name) ? null : 'named';
        // Under `approved` an open link stays open: what the organism published is for every AI.
        const config = { approvedClients: deps.config.approvedClients ?? false, approvedClientList: deps.config.approvedClientList ?? [] };
        return who.kind === 'anonymous' || programApproved(config, { name }) ? null : 'approved';
      };
      const passed: Hit[] = [];
      const kept: Hit[] = [];
      found.forEach((h, i) => {
        if (!h) return;
        const why = reasonOf(h.live);
        if (why) { out[i] = whyBarred(why, h.live, name); kept.push(h); } else passed.push(h);
      });
      if (opts?.asking) return out;
      const reader = who.kind === 'anonymous' ? 'anonymous' : `program:${name || ANY_PROGRAM}`;
      log(passed, 'shown', reader, 'read by an AI the permission allows');
      log(kept, 'refused', reader, 'kept from an AI the permission does not allow');
      // Each place that kept something back has its own rule and its own managers, so each is told, up to
      // the number one answer holds.
      const places = new Map<string, { h: Hit; why: string }>();
      found.forEach((h, i) => { if (h && out[i] !== null && !places.has(placeOf(h))) places.set(placeOf(h), { h, why: out[i]! }); });
      let told = 0;
      for (const { h, why } of places.values()) {
        if (told >= BARRED_NOTICES) break;
        if (await notice(h, why)) told++;
      }
      return out;
    },

    async modelRule(targets) {
      const live = (await hits(targets)).filter((h): h is Hit => !!h && (h.live.allow === 'local' || h.live.allow === 'named')).map(h => h.live);
      return live.length ? model => live.every(l => modelBarred(l, model) === null) : null;
    },

    async use(targets, use) {
      const found = (await hits(targets)).filter((h): h is Hit => !!h);
      if (!found.length) return { refusal: null, accept: () => {} };
      const reasonOf = (live: LiveRule): Barred | null => modelBarred(live, use.model);
      const reader = `model:${use.model || ANY_PROGRAM}`.slice(0, 200);
      const kept = found.filter(h => reasonOf(h.live) !== null);
      if (kept.length) {
        log(kept, 'refused', reader, `refused for an AI call (${use.capability})`);
        const why = whyBarred(reasonOf(kept[0]!.live)!, kept[0]!.live, use.model ?? '');
        return { refusal: `${kept.length} of the items for this AI call may not go to it. ${why} Leave them out, or ask the one whose material it is.`, accept: () => {} };
      }
      return { refusal: null, accept: () => log(found, 'used', reader, `given to a model (${use.capability})`) };
    },
  };
}
