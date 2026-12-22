/**
 * @file src/services/ai/image-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a generated picture is stored: through writeStorageFile, the write an upload of the
 *   same bytes goes through, so the key rules (an app's icon and screenshot keys, a company's page key),
 *   the account's storage size, the label's audience cap, the closed node's level and the hold on a file
 *   that is public already apply to a picture as they apply to an upload. The picture had its own direct
 *   storage write, which asked only the publish gate (security review portion 33, F-3b733d9785). One
 *   difference: the picture is paid for when it is stored, so it may be larger than one uploaded file and
 *   may pass the account's size once; the next picture is refused before the payment.
 *
 *   Asked twice. Before the provider is paid (assertPictureMayBeStored): a key the caller may not write
 *   and a full account are refused with nothing spent. After it (storePicture), because the file at the
 *   key or the account's use may have changed while the model drew.
 *
 *   A caller with `ai:use` alone writes a new key, the default `ai-images/` keys, and over a picture the
 *   same app or agent made; over any other file it needs storage:write (services/ai/use-reach.ts).
 *
 *   Nothing here files the publish request: the file is stored at the level it keeps while the owner is
 *   asked, and image.ts files the request or hands it to the AI job (`deferRequest`). The one request
 *   writeStorageFile files is for new bytes of a file that is public already (`held`).
 * @structure PictureTarget · StoredPicture · assertPictureMayBeStored() · picturePlace() · storePicture()
 * @usage
 *   await assertPictureMayBeStored({ storage, config }, target);
 *   // the provider is paid
 *   const place = await picturePlace({ storage, config }, target, key);
 *   const stored = await storePicture({ storage, config }, target, key, place, { data, mime, provenanceId });
 * @version-history
 *   v1.0.1 -- 2026-12-23 -- A paid picture is stored whatever its size, and a node that keeps no
 *     provenance records marks the picture with its maker (change prover, portion 33).
 *   v1.0.0 -- 2026-12-22 -- Initial (security review portion 33, F-3b733d9785).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, StorageFileRecord } from '../../storage/interface.js';
import { checkStorageQuota } from '../quota.js';
import {
  closedFileLevel, fileCapRefusal, fileRaiseAsk, keptFileLevel, type StoragePublishGate,
} from '../stored-files/publish.js';
import { pageKeyWriteRefusal, pageWriterOf } from '../stored-files/page-keys.js';
import { appOwnedKeyRefusal, writeStorageFile, type StoragePublishOutcome } from '../stored-files/write.js';
import type { PublishRequester } from '../publish-requests/store.js';
import type { ClosedNodeWarning } from '../closed-node-level.js';
import { AiCompletionError } from './errors.js';
import { aiFileReplaceRefusal, aiMakerTag, type AiUseActor } from './use-reach.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Whose files the picture goes to, at which key, and who asked for it. */
export interface PictureTarget {
  /** The namespace the picture is stored in. */
  holder: string;
  /** The key the caller named; absent for a default key, which is always new. */
  key?: string;
  /** Asked to be public. */
  wantsPublic: boolean;
  /** The caller, as the route or the MCP session names it. Absent: the node's own work. */
  gate?: StoragePublishGate;
  /** The requester the publish gate asks the owner for, decided before anything was spent. */
  requester: PublishRequester | null;
}

/** The level the picture is stored at, decided before it is stored. */
export interface PicturePlace {
  level: { visibility: StorageFileRecord['visibility']; groupId?: string; workspaceRef?: string };
  /** The owner is asked to make it public; until then the file keeps `level`. */
  asked: PublishRequester | null;
  /** A closed node stored a picture asked public for signed-in accounts. */
  closed: ClosedNodeWarning | null;
}

export type StoredPicture = {
  file: StorageFileRecord;
  /** The file was public already and the new picture waits for the owner; `file` is the public file as it stays. */
  held: boolean;
} & StoragePublishOutcome;

const actorOf = (gate: StoragePublishGate | undefined): AiUseActor | undefined => (gate && 'caller' in gate
  ? {
    principal: gate.caller.principal, roles: gate.caller.roles, scopes: gate.caller.scopes,
    ...(gate.app ? { app: gate.app } : {}), ...(gate.caller.visitor ? { federated: true } : {}),
  }
  : undefined);

const refused = (r: { code: string; status: number; message: string; details?: Record<string, unknown> }): AiCompletionError =>
  new AiCompletionError(r.code, r.status, r.message, r.details);

/** What a key the caller named must pass before and after the provider is paid. Throws the refusal. */
async function assertKeyMayBeWritten(deps: Deps, target: PictureTarget, key: string): Promise<void> {
  const fenced = appOwnedKeyRefusal(key) ?? await pageKeyWriteRefusal(deps, target.holder, key, pageWriterOf(deps, target.gate));
  if (fenced) throw refused(fenced);
  const replaces = await aiFileReplaceRefusal(deps, actorOf(target.gate), target.holder, key);
  if (replaces) throw refused(replaces);
}

/** Refuse, before the provider is paid, a picture that could not be stored: the key's rules, the label's cap, a full account. */
export async function assertPictureMayBeStored(deps: Deps, target: PictureTarget): Promise<void> {
  const { storage, config } = deps;
  if (target.key) {
    await assertKeyMayBeWritten(deps, target, target.key);
    if (target.wantsPublic) {
      const capped = await fileCapRefusal(deps, target.holder, target.key, 'public', undefined, target.gate);
      if (capped) throw refused(capped);
    }
  }
  // How large the picture will be is not known: one byte says whether the account has any room.
  const quota = await checkStorageQuota(config, storage, target.holder, 1, undefined, 'image/png', 0, target.key);
  if (!quota.allowed) throw new AiCompletionError('QUOTA_EXCEEDED', 413, quota.reason ?? 'The storage of this account is full.');
}

/**
 * The level the picture lands at, asked after the model drew: public, 'members' on a closed node, or
 * the level the file keeps while the owner is asked to make it public (a new file: private).
 */
export async function picturePlace(deps: Deps, target: PictureTarget, key: string): Promise<PicturePlace> {
  if (!target.wantsPublic) return { level: { visibility: 'private' }, asked: null, closed: null };
  const closed = target.gate
    ? await closedFileLevel(deps, target.holder, key, 'public' as const)
    : { visibility: 'public' as const, warning: null };
  if (closed.visibility !== 'public') return { level: { visibility: closed.visibility }, asked: null, closed: closed.warning };
  const raise = target.requester
    ? await fileRaiseAsk(deps, target.holder, key, 'public', { requester: target.requester })
    : { kind: 'none' as const };
  return raise.kind === 'ask'
    ? { level: keptFileLevel(raise.existing), asked: raise.requester, closed: null }
    : { level: { visibility: 'public' }, asked: null, closed: null };
}

/** Store the picture the provider sent. `provenanceId` names the record the node minted for these bytes. */
export async function storePicture(
  deps: Deps, target: PictureTarget, key: string, place: PicturePlace,
  picture: { data: Buffer; mime: string; provenanceId?: string },
): Promise<StoredPicture> {
  if (target.key) await assertKeyMayBeWritten(deps, target, key);
  const actor = actorOf(target.gate);
  const maker = picture.provenanceId || !actor ? null : aiMakerTag(actor);
  const written = await writeStorageFile(deps, target.holder, {
    key, data: picture.data, mimeType: picture.mime, alreadyPaid: true,
    ...(maker ? { tags: [maker] } : {}),
    visibility: place.level.visibility,
    ...(place.level.groupId ? { groupId: place.level.groupId } : {}),
    ...(place.level.workspaceRef ? { workspaceRef: place.level.workspaceRef } : {}),
    ...(target.gate ? { publishGate: target.gate } : {}),
    ...(picture.provenanceId ? { aiProvenanceId: picture.provenanceId } : {}),
  });
  if (!written.ok) throw refused(written);
  const warnings = [...(place.closed ? [place.closed] : []), ...(written.warnings ?? [])];
  return {
    file: written.file, held: written.held === true,
    ...(written.publishRequest ? { publishRequest: written.publishRequest } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}
