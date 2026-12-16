/**
 * @file src/tool-dispatch/tool-call-defs-publication.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_publication and aimeat_publication_follow on the CLI dispatch (/local/call): each
 *   action is the REST route of routes/federation-peer/publications.ts (federation phase E).
 * @structure publicationCliTools
 * @usage import { publicationCliTools } from './tool-call-defs-publication.js';
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E).
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { optionalString } from './tool-call-helpers.js';

const pick = (input: Record<string, unknown>, names: string[]): Record<string, unknown> =>
  Object.fromEntries(names.filter(n => input[n] !== undefined).map(n => [n, input[n]]));

export const publicationCliTools: ConnectCliToolDefinition[] = [
  {
    name: 'aimeat_publication',
    handler: async ({ client }, input) => {
      const action = optionalString(input, 'action') ?? 'list';
      if (action === 'list') return client.get('/v1/publications');
      const id = encodeURIComponent(optionalString(input, 'id') ?? '');
      switch (action) {
        case 'create': return client.post('/v1/publications', pick(input, ['id', 'title', 'narrowing', 'feedback_route']));
        case 'update': return client.patch(`/v1/publications/${id}`, pick(input, ['title', 'narrowing', 'feedback_route']));
        case 'issue': return client.post(`/v1/publications/${id}/credentials`, pick(input, ['publications', 'holder_key', 'holder_pq_key', 'holder_node', 'label', 'tags', 'may_narrow', 'days']));
        case 'revoke': return client.delete(`/v1/publications/${id}/credentials/${encodeURIComponent(optionalString(input, 'serial') ?? '')}`);
        case 'post': {
          const ref = pick(input, ['section', 'lang']);
          return client.post(`/v1/publications/${id}/changes`, { ...pick(input, ['kind', 'title', 'text', 'version', 'audience']), ...(Object.keys(ref).length ? { ref } : {}) });
        }
        case 'feedback': {
          const status = optionalString(input, 'status');
          return client.get(`/v1/publications/${id}/feedback${status ? `?status=${encodeURIComponent(status)}` : ''}`);
        }
        case 'feedback_update': {
          const known = input.clear_known === true ? { known: null }
            : optionalString(input, 'known_title') ? { known: { title: optionalString(input, 'known_title'), ...(input.known_audience ? { audience: input.known_audience } : {}) } } : {};
          return client.patch(`/v1/publications/${id}/feedback/${encodeURIComponent(optionalString(input, 'item_id') ?? '')}`, {
            ...pick(input, ['status', 'reply', 'fixed_version', 'duplicate_of', 'acknowledge']), ...known,
          });
        }
        case 'acks': return client.get(`/v1/publications/${id}/changes/${Number(input.seq ?? 0)}/acks`);
        default: throw new Error('INVALID_INPUT: action is list, create, update, issue, revoke, post, feedback, feedback_update or acks.');
      }
    },
  },
  {
    name: 'aimeat_publication_follow',
    handler: async ({ client }, input) => {
      const action = optionalString(input, 'action') ?? 'list';
      if (action === 'list') return client.get('/v1/publications/following');
      if (action === 'follow') return client.post('/v1/publications/following', pick(input, ['publisher_url', 'publication', 'credential']));
      const base = `/v1/publications/following/${encodeURIComponent(optionalString(input, 'publisher') ?? '')}/${encodeURIComponent(optionalString(input, 'publication') ?? '')}`;
      switch (action) {
        case 'read': return client.get(base);
        case 'unfollow': return client.delete(base);
        case 'pull': return client.post(`${base}/pull`, {});
        case 'feedback': {
          const target = pick(input, ['version', 'section', 'lang', 'region', 'device']);
          return client.post(`${base}/ask`, { what: 'feedback', ...pick(input, ['kind', 'text', 'same_as']), ...(Object.keys(target).length ? { target } : {}) });
        }
        case 'status': case 'known': return client.post(`${base}/ask`, { what: action });
        case 'ack': return client.post(`${base}/ask`, { what: 'ack', ...pick(input, ['seq']) });
        case 'notify': return client.post(`${base}/ask`, { what: 'notify', url: input.url ?? null });
        case 'revoke': return client.post(`${base}/ask`, { what: 'revoke', ...pick(input, ['narrowed']) });
        case 'narrow': return client.post(`${base}/narrow`, pick(input, ['holder_key', 'holder_pq_key', 'holder_node', 'label', 'tags', 'days', 'may_narrow', 'may_send_feedback']));
        default: throw new Error('INVALID_INPUT: action is list, follow, read, unfollow, pull, feedback, status, known, ack, notify, revoke or narrow.');
      }
    },
  },
];
