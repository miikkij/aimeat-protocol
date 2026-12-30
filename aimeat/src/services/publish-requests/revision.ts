/**
 * @file src/services/publish-requests/revision.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content a waiting request is bound to, and its revision: what its reader was shown, as
 *   one short value. A second ask moves a waiting request to newer content under the same request id. The
 *   summary carries the revision, the notice's approving button sends it, and decidePublishRequest refuses
 *   an approval that names another one than the request has now (409 REQUEST_CHANGED, the request still
 *   waits). A decision without a revision is taken as before.
 *
 *     public-update            the item list (public-update-types.ts publicUpdateRevision)
 *     extension-email-policy   the version and the digest of the extension's code the approval binds:
 *     extension-code           every later version of the code moves a waiting question to itself
 *     every other kind         the content fields of its target (boundContent), and the boards that open
 *                              with it; a target that binds no content has no revision
 *
 *   ONE RULE WITH THE NOTICE. store.ts asks the approvers again when contentMoved() or otherOpens() says the
 *   content is another one, which is when the revision changes: a button that still stands names the
 *   revision the request has.
 * @structure CONTENT_BINDING_FIELDS · contentBindingMoved · contentMoved · requestRevision · revisionChangedMessage
 * @usage
 *   const now = requestRevision(request);
 *   if (now && typeof sent === 'string' && sent !== now) return fail(409, 'REQUEST_CHANGED', revisionChangedMessage(request));
 * @version-history
 *   v1.1.0 — 2026-12-30 — Every kind whose target binds content has a revision. The binding fields and
 *     contentMoved moved here from store.ts (security review portion 98).
 *   v1.0.0 — 2026-12-30 — Initial: publicUpdateRevision's rule for one more shape (security review portion 98, F1).
 */
import { createHash } from 'node:crypto';
import { stableStringify } from '../../utils/stable-json.js';
import type { PublishKind } from './internal/kinds.js';
import type { PublishOpens } from './internal/opens.js';
import { publicUpdateRevision, type PublicUpdateItem } from './public-update-types.js';

interface Revised {
  kind: PublishKind;
  target: Record<string, string | number>;
  title?: string;
  updates?: PublicUpdateItem[];
  opens?: PublishOpens[];
  /** Present on a question that makes nothing public. */
  approval?: object;
}
type Target = Record<string, unknown>;

/** The target fields that bind the request to one content, not to one target: left out of the fingerprint. */
export const CONTENT_BINDING_FIELDS: ReadonlySet<string> = new Set(['version', 'digest', 'entry_digests']);

const bindingOf = (target: Target): Target =>
  Object.fromEntries([...CONTENT_BINDING_FIELDS].filter(k => target[k] !== undefined && target[k] !== null).map(k => [k, target[k]]));

/** Does `next` bind other content than `prev` (a version, digest or entry digest that differs)? */
export function contentBindingMoved(prev: Target, next: Target): boolean {
  return stableStringify(bindingOf(prev)) !== stableStringify(bindingOf(next));
}

/**
 * The content a target names. A `digest` covers a whole memory value, skill or cortex, so the same digest
 * under a new version is the same content; anything else (knowledge entry digests leave the manifest out)
 * is named by every binding field.
 */
const boundContent = (target: Target): Target =>
  (typeof target.digest === 'string' && target.entry_digests === undefined ? { digest: target.digest } : bindingOf(target));

/** Does `next` name other content than `prev`? */
export function contentMoved(prev: Target, next: Target): boolean {
  return stableStringify(boundContent(prev)) !== stableStringify(boundContent(next));
}

/** The kinds whose approval binds an extension's code by `version` and `digest`. */
const CODE_KINDS: ReadonlySet<PublishKind> = new Set<PublishKind>(['extension-email-policy', 'extension-code']);

const short = (words: string): string => createHash('sha256').update(words).digest('hex').slice(0, 24);

/** The revision of what this request asks now, or undefined for a request that binds no content. */
export function requestRevision(request: Revised): string | undefined {
  if (request.updates) return publicUpdateRevision(request.updates);
  if (CODE_KINDS.has(request.kind)) return short(`${request.target.version ?? ''}\n${request.target.digest ?? ''}`);
  const content = boundContent(request.target);
  const boards = (request.opens ?? []).map(o => o.id).sort();
  if (!Object.keys(content).length && !boards.length) return undefined;
  return short(stableStringify({ content, boards }));
}

/** The kinds whose version is one a person sees on the thing itself; the others hold a time or a hash. */
const NAMED_VERSION_KINDS: ReadonlySet<PublishKind> = new Set<PublishKind>(['app', 'cortex', 'skill', 'package', 'internet-opening']);

/** What an approval that names an earlier revision is told: what changed, and what to do. */
export function revisionChangedMessage(request: Revised): string {
  if (request.updates) {
    const n = request.updates.length;
    return `The changes in this request changed after you opened it: it now holds ${n} change${n === 1 ? '' : 's'}. Nothing was applied, and the request still waits. Read the new list and approve again.`;
  }
  const again = 'and the request still waits. Read the request again and approve with the revision it has now.';
  if (CODE_KINDS.has(request.kind)) {
    return `The code of the extension ${request.target.extension} changed after you read this request: it is now about version ${request.target.version}. Nothing was allowed, ${again}`;
  }
  const what = request.title || 'the content';
  const version = NAMED_VERSION_KINDS.has(request.kind) && request.target.version !== undefined ? ` It is now about version ${request.target.version}.` : '';
  const boards = request.opens?.length ? ` These boards become public with it: ${request.opens.map(o => o.name).join(', ')}.` : '';
  return `${what.charAt(0).toUpperCase()}${what.slice(1)} changed after you read this request.${version}${boards} Nothing was ${request.approval ? 'allowed' : 'made public'}, ${again}`;
}
