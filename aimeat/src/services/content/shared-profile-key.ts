/**
 * @file src/services/content/shared-profile-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a workspace document's shared fingerprint is stored, as keys only. It imports
 *   only the key reader services/workspace/record-key.ts, which imports nothing, so the workspace
 *   delete path (services/workspace/write.ts) and the content pipeline can both read it without an
 *   import cycle through the content service.
 *
 *   TWO READINGS OF A DOCUMENT KEY. workspaceDocOfKey answers the published copy (`.latest`) alone:
 *   the fingerprint, the publish signal and the public share stream follow only that copy.
 *   workspaceDocCopyOfKey answers every current copy of the same document (`.latest`, `.draft`, and
 *   the bare key that records were written under before roles): the content risk marks take the
 *   workspace's settings for all three (services/content/risk-store.ts homeOf).
 *
 *   One record per document, `organism.<org>.w.<ws>.meta.fingerprint.<namespace>~<id>`, held by the
 *   node's own identity (`system@<node>`) and private. The `meta.` prefix keeps it out of the
 *   workspace read, the index and the content search, as the comments are kept out
 *   (services/organism/comments.ts); being under the workspace's prefix makes it go wherever the
 *   workspace's own keys go. Readers reach it only through the content service, which asks the
 *   workspace read gate first (shared-profile.ts). Decision
 *   decision-sormenj-lki-yksi-yhteinen-per-ty-tilan-asiakirja-sama-lukulu (Jouni, 2026-11-03).
 * @structure SHARED_PROFILE_PART · workspaceDocOfKey · WorkspaceDocCopy · workspaceDocCopyOfKey · workspaceItemOfKey ·
 *   sharedProfileKeyOf · sharedProfilePrefixOf · systemOwnerOf
 * @usage const key = sharedProfileKeyOf('org1', 'ws-a', 'shared.notes', 'doc-1');
 * @version-history
 *   2026-12-23 — workspaceItemOfKey: the workspace's readme follows the workspace's content risk rules, as
 *     its documents do (security review portion 41).
 *   2026-12-23 — A `~` inside a namespace or an id is escaped, so two documents never share one record
 *     (security review portion 41, u007's open condition). The key of every other document is the same.
 *   2026-12-16 — workspaceDocCopyOfKey: a document's draft and bare key name the same workspace document
 *     as its `.latest` key (wish-content-risk-settings-of-bare-and-draft-document-keys-the-ar).
 *   v1.0.0 — 2026-11-03 — Initial (wish-sormenj-lki-jaetuksi-yksi-per-ty-tilan-asiakirja-ja-ty-tilan).
 */
import { isNodeReservedPart } from '../workspace/record-key.js';

/** The part of a workspace's meta namespace that holds the shared fingerprints. */
export const SHARED_PROFILE_PART = 'meta.fingerprint.';

/**
 * The organism and workspace of a published workspace document's key
 * (`organism.<org>.w.<ws>.<namespace>.<id>.latest`), or null for any other key. Which part of
 * `rest` is the namespace and which the id is the manifest's to say (shared-profile.ts). The draft
 * and the bare key of the same document give null here; workspaceDocCopyOfKey answers them.
 */
export function workspaceDocOfKey(key: string): { organismId: string; ws: string; rest: string } | null {
  const m = /^organism\.([^.]+)\.w\.([^.]+)\.(.+)\.latest$/.exec(key);
  if (!m || m[3].startsWith('meta.')) return null;
  return { organismId: m[1], ws: m[2], rest: m[3] };
}

/** Which current copy of a workspace document a key is. */
export type WorkspaceDocCopy = 'latest' | 'draft' | 'bare';

/**
 * The organism and workspace of any current copy of a workspace document, and which copy the key is:
 * `<namespace>.<id>.latest` (read exactly as workspaceDocOfKey reads it), `<namespace>.<id>.draft`,
 * or the bare `<namespace>.<id>` written before roles. Null for every other key: a `.version.N`
 * history row, a part the node keeps for itself (`meta.*`, `access.*`, `skills.*`,
 * services/workspace/record-key.ts isNodeReservedPart), a bare rest of one part (no namespace and id
 * in it), a key outside a workspace, and a person's own key.
 */
export function workspaceDocCopyOfKey(key: string): { organismId: string; ws: string; rest: string; copy: WorkspaceDocCopy } | null {
  const latest = workspaceDocOfKey(key);
  if (latest) return { ...latest, copy: 'latest' };
  const m = /^organism\.([^.]+)\.w\.([^.]+)\.(.+)$/.exec(key);
  // `meta.` as workspaceDocOfKey leaves it out, so the three copies of one key always agree.
  if (!m || m[3].startsWith('meta.') || isNodeReservedPart(m[3]) || /\.version\.\d+$/.test(m[3]) || m[3].endsWith('.latest')) return null;
  const draft = m[3].endsWith('.draft');
  const rest = draft ? m[3].slice(0, -'.draft'.length) : m[3];
  if (!rest.includes('.')) return null;
  return { organismId: m[1], ws: m[2], rest, copy: draft ? 'draft' : 'bare' };
}

/**
 * The workspace whose rules an item of this key follows: a workspace document's current copy
 * (workspaceDocCopyOfKey), or the workspace's readme, which every member reads as they read its
 * documents. Null for every other key, the node's own `meta.*` records included.
 */
export function workspaceItemOfKey(key: string): { organismId: string; ws: string } | null {
  const doc = workspaceDocCopyOfKey(key);
  if (doc) return { organismId: doc.organismId, ws: doc.ws };
  const m = /^organism\.([^.]+)\.w\.([^.]+)\.meta\.readme$/.exec(key);
  return m ? { organismId: m[1], ws: m[2] } : null;
}

/** A namespace and an id may hold a `~` of their own, which is the separator here; every other name stays as it is. */
const keyPart = (s: string): string => s.replace(/[%~]/g, (c) => (c === '~' ? '%7E' : '%25'));

/** The shared fingerprint record of one workspace document. */
export function sharedProfileKeyOf(organismId: string, ws: string, namespace: string, id: string): string {
  return `organism.${organismId}.w.${ws}.${SHARED_PROFILE_PART}${keyPart(namespace)}~${keyPart(id)}`;
}

/** Every shared fingerprint record of one workspace starts with this. */
export function sharedProfilePrefixOf(organismId: string, ws: string): string {
  return `organism.${organismId}.w.${ws}.${SHARED_PROFILE_PART}`;
}

/** The node's own identity, which holds the shared fingerprints. */
export function systemOwnerOf(nodeId: string): string { return `system@${nodeId}`; }
