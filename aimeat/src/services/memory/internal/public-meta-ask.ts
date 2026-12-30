/**
 * @file src/services/memory/internal/public-meta-ask.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two of a workspace's own records open an address to anyone: a public intake form
 *   (`meta.intake.<id>`) and the share (`meta.share`). Their own tools ask the publish gate, and a memory
 *   write of the same record asks it here, so the answer is one whichever way the record is written
 *   (Jouni, 2026-12-30).
 *     - A form is stored switched off and its request goes to the owner, as the define call does it.
 *     - A share that opens more is refused with the name of the tool that opens it, or that files the
 *       request: the share's request names pages, which only that service knows.
 *   Nothing is read or asked where the node's gate is off, for the person, and for a writer that holds
 *   publish:public.
 * @structure IntakeFormWriteAsk · publicMetaWriteAsk · shareOpensMore
 * @usage const meta = await publicMetaWriteAsk(ctx, writer, key, value);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { localAccountName, ownerGhiiOf } from '../../../utils/gaii.js';
import { memoryWriterAsk, type MemoryPublishWriter } from '../../memory-gate/publish-gate.js';
import { readWorkspaceMetaRecord } from '../../place/meta-read.js';
import type { CarriedPublishGate } from '../../publish-requests/door.js';
import type { IntakeFormPlace } from '../../publish-requests/intake-form-ask.js';
import type { PublishRequester, PublishStoreCtx } from '../../publish-requests/store.js';

type Fields = Record<string, unknown>;

/** What is filed once the form is stored switched off. `value` is the form as it is stored. */
export interface IntakeFormWriteAsk {
  gate: CarriedPublishGate; requester: PublishRequester; at: IntakeFormPlace; value: Fields;
}

/** A form id is the whole rest of the key, with a dot in it too: the public address reads any id. */
const META_KEY = /^organism\.([^.]+)\.w\.([^.]+)\.meta\.(?:(share)|intake\.(.+))$/s;

const fieldsOf = (v: unknown): Fields => (v && typeof v === 'object' && !Array.isArray(v) ? v as Fields : {});

type ShareSetting = { on: boolean; until: number };

/** The on and off settings of a share under one name each: the workspace, its spaces, its pages. An end
 *  date the share service cannot read ends nothing (shareEndPassed), so it is no end here too. */
function settingsOf(share: Fields): Map<string, ShareSetting> {
  const until = fieldsOf(share.until);
  const end = (k: string): number => {
    const at = typeof until[k] === 'string' ? Date.parse(until[k] as string) : NaN;
    return Number.isNaN(at) ? Infinity : at;
  };
  return new Map([
    ['*', { on: !!share.public, until: end('*') }],
    ...Object.entries(fieldsOf(share.spaces)).map(([k, on]) => [`space:${k}`, { on: !!on, until: end(`space:${k}`) }] as const),
    ...Object.entries(fieldsOf(share.docs)).map(([k, on]) => [`page:${k}`, { on: !!on, until: end(k) }] as const),
  ]);
}

/** The setting that decides for `name`, as isDocPublicAt chooses it: the page's own, then its space's, then the workspace's. */
function settingFor(settings: Map<string, ShareSetting>, name: string): ShareSetting {
  const space = name.startsWith('page:') ? `space:${name.slice('page:'.length).split('/')[0]}` : name;
  return settings.get(name) ?? settings.get(space) ?? settings.get('*')!;
}

/** A share's access as the share service resolves it: a word it does not know is the open one. */
const isOpenAccess = (share: Fields): boolean => !['password', 'account', 'organism'].includes(String(share.access));

/**
 * Does `after` hand anyone with the link something `before` did not? A setting switched on, an end date
 * taken away or moved later, a page's or a space's own setting taken away where the wider one opens it
 * for longer, or the access made open. Each name either share holds is compared by the setting that
 * decides for it.
 */
export function shareOpensMore(beforeValue: unknown, afterValue: unknown): boolean {
  const after = fieldsOf(afterValue);
  if (!isOpenAccess(after)) return false;
  const now = settingsOf(after);
  if (![...now.values()].some(s => s.on)) return false;
  const before = fieldsOf(beforeValue);
  if (!isOpenAccess(before)) return true;
  const was = settingsOf(before);
  return [...new Set([...was.keys(), ...now.keys()])].some((name) => {
    const [old, s] = [settingFor(was, name), settingFor(now, name)];
    return s.on && (!old.on || s.until > old.until);
  });
}

/** What a memory write of `key` answers: null when nothing is asked, the refusal, or the value to store and the question. */
export async function publicMetaWriteAsk(
  ctx: PublishStoreCtx, writer: MemoryPublishWriter, key: string, value: unknown,
): Promise<{ refused: { status: number; code: string; message: string } } | { ask: IntakeFormWriteAsk } | null> {
  const m = META_KEY.exec(key);
  if (!m) return null;
  // The cheap questions first: a value that opens nothing asks nothing, and with the gate off, or for a
  // writer the gate allows, nothing is read.
  const form = fieldsOf(value);
  if (m[3] ? !shareOpensMore(undefined, value) : !form.enabled) return null;
  const ask = memoryWriterAsk(ctx, writer);
  if (ask.kind === 'allowed') return null;
  const [, org, ws, share, formId] = m as unknown as [string, string, string, string | undefined, string];
  const counted = async (rel: string) => (await readWorkspaceMetaRecord(ctx.storage, org, ws, rel, ctx.config.nodeId))?.value;
  if (share) {
    if (!shareOpensMore(await counted('meta.share'), value)) return null;
    return { refused: {
      status: 403, code: 'PUBLISH_NOT_ALLOWED',
      message: 'This share would open more of the workspace to anyone with the link, and nothing was written. '
        + 'Share it with aimeat_workspace_share (PUT /v1/organisms/{id}/workspace/share): it shares at once with the publish:public permission, and otherwise files the request your owner approves with one press.',
    } };
  }
  if (fieldsOf(await counted(`meta.intake.${formId}`)).enabled) return null;
  if (ask.kind === 'refused') return { refused: { status: ask.status, code: ask.code, message: ask.message } };
  return { ask: {
    gate: { carried: ask, owner: localAccountName(ownerGhiiOf(writer.targetGaii)) }, requester: ask.requester,
    at: { org, ws, formId }, value: { ...form, enabled: false },
  } };
}
