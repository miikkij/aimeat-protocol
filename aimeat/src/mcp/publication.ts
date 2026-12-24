/**
 * @file src/mcp/publication.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_publication and aimeat_publication_follow on the node MCP (federation phase E): the
 *   functions of services/federation/publications/ that the routes of routes/federation-peer/publications.ts
 *   call, for the signed-in account, with the words those routes ask (memory:read to read and
 *   memory:write to change a publication; social:write to act as a follower).
 * @structure registerPublicationTools(mcp, storage, config, caller)
 * @usage registerPublicationTools(mcp, storage, config, caller);
 * @version-history
 *   v1.0.1 — 2026-12-23 — create says that a signed-in account asks, so an account erased meanwhile gets no
 *     publication (change-prover run on portion 47).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { scopeDeniedText } from './scope-denied-answer.js';
import { requiredScopeForAction } from '../tool-catalog/action-scopes.js';
import {
  createPublication, listPublications, updatePublication, issueCredential, revokeCredential, postChange, feedbackList,
  feedbackUpdate, safetyAcks, type Out,
} from '../services/federation/publications/publisher.js';
import {
  followOp, listFollowing, readFollowed, unfollowOp, pullOp, followerAsk, narrowOp,
} from '../services/federation/publications/follower.js';
import type { SendKind, Tags } from '../services/federation/publications/documents.js';
import type { ChangeKind } from '../services/federation/publications/store.js';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const tags = (v: unknown): Tags | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? v as Tags : undefined);
const reply = (out: Out) => {
  if (!out.ok) return toolError(out.code, out.message);
  const data: Record<string, unknown> = { ...out };
  delete data.ok;
  return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
};

export function registerPublicationTools(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const deps = { storage, config };
  const denied = (tool: string, word: string, c: CallerContext) => ({
    content: [{ type: 'text' as const, text: scopeDeniedText(tool, [word], { baseUrl: config.baseUrl, agentGaii: c.principal }) }], isError: true as const,
  });

  mcp.registerTool('aimeat_publication', {
    description: descriptionFor('aimeat_publication'), inputSchema: zodShapeFor('aimeat_publication'), annotations: annotationsFor('aimeat_publication'),
  }, async (args) => {
    const c = caller();
    const a = args as Record<string, unknown>;
    const action = String(a.action ?? 'list');
    const word = requiredScopeForAction('aimeat_publication', action) ?? 'memory:write';
    if (!c.has(word)) return denied('aimeat_publication', word, c);
    const id = str(a.id) ?? '';
    if (action === 'list') return reply(await listPublications(deps, c.owner));
    if (!id) return toolError('VALIDATION_ERROR', `${action} needs id.`);
    switch (action) {
      case 'create':
        if (!str(a.title)) return toolError('VALIDATION_ERROR', 'create needs title.');
        return reply(await createPublication(deps, c.owner, { id, title: str(a.title)!, narrowing: bool(a.narrowing), feedback_route: str(a.feedback_route) as 'direct' | 'chain' | undefined }, { signedIn: true }));
      case 'update':
        return reply(await updatePublication(deps, c.owner, id, { title: str(a.title), narrowing: bool(a.narrowing), feedback_route: str(a.feedback_route) as 'direct' | 'chain' | undefined }));
      case 'issue':
        if (!str(a.holder_key)) return toolError('VALIDATION_ERROR', 'issue needs holder_key.');
        return reply(await issueCredential(deps, c.owner, {
          publications: Array.isArray(a.publications) ? a.publications as string[] : [id], holder_key: str(a.holder_key)!,
          holder_pq_key: str(a.holder_pq_key), holder_node: str(a.holder_node), label: str(a.label), tags: tags(a.tags),
          may_send: ['feedback'] as SendKind[], may_narrow: bool(a.may_narrow), days: num(a.days),
        }));
      case 'revoke':
        if (!str(a.serial)) return toolError('VALIDATION_ERROR', 'revoke needs serial.');
        return reply(await revokeCredential(deps, c.owner, id, str(a.serial)!));
      case 'post':
        if (!str(a.title)) return toolError('VALIDATION_ERROR', 'post needs title.');
        return reply(await postChange(deps, c.owner, id, {
          kind: str(a.kind) as ChangeKind | undefined, title: str(a.title)!, text: str(a.text), version: str(a.version),
          ...(str(a.section) || str(a.lang) ? { ref: { ...(str(a.section) ? { section: str(a.section) } : {}), ...(str(a.lang) ? { lang: str(a.lang) } : {}) } } : {}),
          audience: tags(a.audience),
        }));
      case 'feedback':
        return reply(await feedbackList(deps, c.owner, id, str(a.status)));
      case 'feedback_update':
        if (!str(a.item_id)) return toolError('VALIDATION_ERROR', 'feedback_update needs item_id.');
        return reply(await feedbackUpdate(deps, c.owner, id, str(a.item_id)!, {
          status: str(a.status), reply: str(a.reply), fixed_version: str(a.fixed_version), duplicate_of: str(a.duplicate_of),
          ...(a.clear_known === true ? { known: null } : str(a.known_title) ? { known: { title: str(a.known_title)!, audience: tags(a.known_audience) } } : {}),
          acknowledge: bool(a.acknowledge),
        }));
      case 'acks':
        if (num(a.seq) === undefined) return toolError('VALIDATION_ERROR', 'acks needs seq.');
        return reply(await safetyAcks(deps, c.owner, id, num(a.seq)!));
      default:
        return toolError('VALIDATION_ERROR', 'action is list, create, update, issue, revoke, post, feedback, feedback_update or acks.');
    }
  });

  mcp.registerTool('aimeat_publication_follow', {
    description: descriptionFor('aimeat_publication_follow'), inputSchema: zodShapeFor('aimeat_publication_follow'), annotations: annotationsFor('aimeat_publication_follow'),
  }, async (args) => {
    const c = caller();
    const a = args as Record<string, unknown>;
    const action = String(a.action ?? 'list');
    const word = requiredScopeForAction('aimeat_publication_follow', action) ?? 'social:write';
    if (!c.has(word)) return denied('aimeat_publication_follow', word, c);
    if (action === 'list') return reply(await listFollowing(deps, c.owner));
    const publication = str(a.publication) ?? '';
    if (!publication) return toolError('VALIDATION_ERROR', `${action} needs publication.`);
    if (action === 'follow') {
      if (!str(a.publisher_url) || !Array.isArray(a.credential)) return toolError('VALIDATION_ERROR', 'follow needs publisher_url and credential.');
      return reply(await followOp(deps, c.owner, { publisher_url: str(a.publisher_url)!, publication, credential: a.credential }));
    }
    const publisher = str(a.publisher) ?? '';
    if (!publisher) return toolError('VALIDATION_ERROR', `${action} needs publisher, the publisher's node id.`);
    switch (action) {
      case 'read': return reply(await readFollowed(deps, c.owner, publisher, publication));
      case 'unfollow': return reply(await unfollowOp(deps, c.owner, publisher, publication));
      case 'pull': return reply(await pullOp(deps, c.owner, publisher, publication));
      case 'feedback': {
        const target = Object.fromEntries(['version', 'section', 'lang', 'region', 'device'].filter(k => str(a[k])).map(k => [k, str(a[k])]));
        return reply(await followerAsk(deps, c.owner, publisher, publication, 'feedback', {
          ...(str(a.kind) ? { kind: str(a.kind) } : {}), ...(str(a.text) ? { text: str(a.text) } : {}), ...(str(a.same_as) ? { same_as: str(a.same_as) } : {}),
          ...(Object.keys(target).length ? { target } : {}),
        }));
      }
      case 'status': return reply(await followerAsk(deps, c.owner, publisher, publication, 'status', {}));
      case 'known': return reply(await followerAsk(deps, c.owner, publisher, publication, 'known', {}));
      case 'ack':
        if (num(a.seq) === undefined) return toolError('VALIDATION_ERROR', 'ack needs seq.');
        return reply(await followerAsk(deps, c.owner, publisher, publication, 'ack', { seq: num(a.seq) }));
      case 'notify': return reply(await followerAsk(deps, c.owner, publisher, publication, 'notify', { url: str(a.url) ?? null }));
      case 'revoke':
        if (!a.narrowed) return toolError('VALIDATION_ERROR', 'revoke needs narrowed.');
        return reply(await followerAsk(deps, c.owner, publisher, publication, 'revoke', { narrowed: a.narrowed }));
      case 'narrow':
        if (!str(a.holder_key)) return toolError('VALIDATION_ERROR', 'narrow needs holder_key.');
        return reply(await narrowOp(deps, c.owner, publisher, publication, {
          holder_key: str(a.holder_key)!, holder_pq_key: str(a.holder_pq_key), holder_node: str(a.holder_node), label: str(a.label),
          tags: tags(a.tags), days: num(a.days), may_narrow: bool(a.may_narrow), may_send_feedback: bool(a.may_send_feedback),
        }));
      default:
        return toolError('VALIDATION_ERROR', 'action is list, follow, read, unfollow, pull, feedback, status, known, ack, notify, revoke or narrow.');
    }
  });
}
