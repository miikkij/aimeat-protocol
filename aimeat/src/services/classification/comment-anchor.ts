/**
 * @file src/services/classification/comment-anchor.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a workspace comment is on, as label addresses. A comment is readable only by those
 *   who may read what it is on (Core COL-10), so its effective label is at least that content's
 *   (effective.ts), in every read that asks the effective label: the thread, the batch, an export, a
 *   memory read and the explorer.
 *
 *   A comment's key names a space and an instance (services/place/comment-thread.ts commentPrefix). The
 *   space is spelled as the comment's writer gave it: its namespace, or its name, which only the
 *   workspace's manifest turns into the namespace the content is stored under. The instance is a document
 *   or a row, so both addresses are asked; only the one that exists carries a label.
 *
 *   COST. Nothing is read for a list without comments. With comments, one manifest read per workspace.
 * @structure CommentAnchor · commentAnchors()
 * @usage const anchors = await commentAnchors(storage, targets);   // Map by targetId()
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import type { Storage, ContentLabelTarget } from '../../storage/interface.js';
import { currentNodeId } from '../../utils/gaii.js';
import { objectValue } from '../../utils/stored-value.js';
import { workspaceMetaReader, type WorkspaceMetaReader } from '../place/meta-read.js';
import { targetId } from './label-rows.js';
import { rowTarget } from './row-address.js';
import { scopeOrganism } from './policy.js';

/** One address a comment can be on: a document's and a row's, for one spelling of the space. */
export interface CommentAnchor {
  document: ContentLabelTarget;
  row: ContentLabelTarget;
}

/** organism.<id>.w.<ws>.meta.comments.<space>~<instance>.<comment id> */
const COMMENT_KEY = /^organism\.([^.]+)\.w\.([^.]+)\.meta\.comments\.(.+)\.[^.]+$/;

interface CommentPlace {
  organismId: string;
  ws: string;
  /** Every way to divide `<space>~<instance>`: a `~` in either part leaves the key with more than one. */
  on: Array<{ space: string; instance: string }>;
}

function placeOf(t: ContentLabelTarget): CommentPlace | null {
  if (t.kind !== 'memory' || !scopeOrganism(t.scope)) return null;
  const m = COMMENT_KEY.exec(t.key);
  if (!m) return null;
  const thread = m[3]!;
  const on: CommentPlace['on'] = [];
  for (let at = thread.indexOf('~'); at >= 0; at = thread.indexOf('~', at + 1)) {
    if (at > 0 && at < thread.length - 1) on.push({ space: thread.slice(0, at), instance: thread.slice(at + 1) });
  }
  return on.length ? { organismId: m[1]!, ws: m[2]!, on } : null;
}

/** A workspace's spaces as its manifest holds them. */
type Spaces = Array<{ name: unknown; namespace: string }>;

async function spacesOf(reader: WorkspaceMetaReader, ws: string): Promise<Spaces> {
  const manifest = await reader.read(ws, 'meta.manifest', { archived: 'include' });
  const types = objectValue(manifest?.value)?.objectTypes;
  return (Array.isArray(types) ? types as unknown[] : []).flatMap(raw => {
    const type = objectValue(raw);
    return typeof type?.namespace === 'string' && type.namespace ? [{ name: type.name, namespace: type.namespace }] : [];
  });
}

/**
 * The namespaces a comment's spelling of its space can mean: itself, and those of the spaces it names. A
 * spelling the manifest does not have (a space renamed after the comment was written) can mean any of
 * them, so the instance is looked for in each.
 */
function namespacesFor(spelled: string, spaces: Spaces): string[] {
  const known = spaces.filter(s => s.name === spelled || s.namespace === spelled);
  return [...new Set([spelled, ...(known.length ? known : spaces).map(s => s.namespace)])];
}

/** What each comment among `targets` is on, by targetId; a target that is no comment has no entry. */
export async function commentAnchors(storage: Storage, targets: readonly ContentLabelTarget[]): Promise<Map<string, CommentAnchor[]>> {
  const out = new Map<string, CommentAnchor[]>();
  const comments = targets.flatMap(t => { const place = placeOf(t); return place ? [{ id: targetId(t), place }] : []; });
  if (!comments.length) return out;
  const nodeId = currentNodeId();
  const readers = new Map<string, WorkspaceMetaReader>();
  const manifests = new Map<string, Promise<Spaces>>();
  const spacesIn = (organismId: string, ws: string): Promise<Spaces> => {
    if (!nodeId) return Promise.resolve([]);
    const at = `${organismId}\u0000${ws}`;
    let found = manifests.get(at);
    if (!found) {
      const reader = readers.get(organismId) ?? workspaceMetaReader(storage, organismId, nodeId);
      readers.set(organismId, reader);
      manifests.set(at, found = spacesOf(reader, ws));
    }
    return found;
  };
  for (const { id, place: { organismId, ws, on } } of comments) {
    const spaces = await spacesIn(organismId, ws);
    out.set(id, on.flatMap(({ space, instance }) => namespacesFor(space, spaces).map(ns => ({
      document: { kind: 'memory' as const, scope: `organism:${organismId}`, key: `organism.${organismId}.w.${ws}.${ns}.${instance}` },
      row: rowTarget(organismId, ws, ns, instance),
    }))));
  }
  return out;
}
