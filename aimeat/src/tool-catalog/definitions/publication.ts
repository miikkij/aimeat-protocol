/**
 * @file src/tool-catalog/definitions/publication.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_publication and aimeat_publication_follow: a publication network (federation phase
 *   E, decisions P11, P12, P17, P18 and P19). The publisher gives partners a signed use-right credential,
 *   posts changes for audiences and handles the feedback they send back; a partner's node follows with
 *   its credential, keeps a local copy, sends feedback and narrows its credential further down. One
 *   handler each on the node MCP (mcp/publication.ts) and the CLI dispatch, over the routes of
 *   routes/federation-peer/publications.ts.
 * @structure PUBLICATION_ACTIONS · FOLLOW_ACTIONS · PUBLICATION_SCOPES · FOLLOW_SCOPES · publicationTools
 * @usage import { publicationTools } from './definitions/publication.js';
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-24 — aimeat_publication_follow names ALREADY_FOLLOWING (Jouni, 2026-12-24).
 *   v1.0.2 — 2026-12-23 — The follower's refusals name NOTIFY_LIMIT, REVOKE_LIMIT and PUBLICATION_ENDED (security review portion 47).
 *   v1.0.1 — 2026-12-17 — Both descriptions name EXTERNAL_ACCOUNT: an outsider's account publishes and follows nothing.
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E). The catalog carries the read word; each action asks its
 *     own (PUBLICATION_SCOPES, FOLLOW_SCOPES through action-scopes.ts), as its REST route does.
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const PUBLICATION_ACTIONS = ['list', 'create', 'update', 'issue', 'revoke', 'post', 'feedback', 'feedback_update', 'acks'] as const;
export const FOLLOW_ACTIONS = ['list', 'follow', 'read', 'unfollow', 'pull', 'feedback', 'status', 'known', 'ack', 'notify', 'revoke', 'narrow'] as const;

/** Each action's word, as its REST route asks it: a read memory:read, a change of a publication memory:write. */
export const PUBLICATION_SCOPES: Record<typeof PUBLICATION_ACTIONS[number], string> = {
  list: 'memory:read', feedback: 'memory:read', acks: 'memory:read',
  create: 'memory:write', update: 'memory:write', issue: 'memory:write', revoke: 'memory:write', post: 'memory:write', feedback_update: 'memory:write',
};
/** Each action's word for a follower: reading the local copy memory:read, everything that acts social:write. */
export const FOLLOW_SCOPES: Record<typeof FOLLOW_ACTIONS[number], string> = {
  list: 'memory:read', read: 'memory:read',
  follow: 'social:write', unfollow: 'social:write', pull: 'social:write', feedback: 'social:write', status: 'social:write',
  known: 'social:write', ack: 'social:write', notify: 'social:write', revoke: 'social:write', narrow: 'social:write',
};

const TAGS = z.record(z.string().max(32), z.array(z.string().max(64)).min(1).max(20));
const SIGNED = z.object({ text: z.string().max(65536), signature: z.string().max(512), pq_signature: z.string().max(8192).optional() }).strict();
const tagsText = 'Audience tags as { dimension: [values] }, such as { "tier": ["gold"], "lang": ["pt-PT"], "devices": ["17"] }: at most 8 dimensions of 1 to 20 values.';

export const publicationTools = [
  {
    name: 'aimeat_publication',
    description: 'Your publications to partners: a manual, update notes, a price list or device status that tens of thousands of partner companies, their nodes and their agents follow, without a peer link per partner. '
      + '"list" (the default) your publications; "create" one (`id`, `title`; `narrowing` true lets a partner pass its credential on to a reseller, off by default; `feedback_route` "chain" takes feedback only through the one who passed a credential on, "direct" by default); "update" those settings; '
      + '"issue" a signed use-right credential for a partner\'s key (`holder_key`, the partner node\'s public key with `holder_node`, or an agent\'s own key), with audience `tags`, `days` and `may_narrow`: give the partner the `credential` and this node\'s address; "revoke" a credential `serial`, which also ends every credential narrowed from it; '
      + '"post" a change (`title`, `text`, `version`, `section`, `lang`, `audience`; `kind` update, notice or safety: a safety notice asks every holder of its audience to acknowledge it); "acks" who acknowledged safety notice `seq` and who has not; '
      + '"feedback" what holders sent back (the same items and statuses as app feedback: new, read, working, fixed, declined, duplicate); "feedback_update" one item (`item_id`: `status`, `reply`, `fixed_version`, `duplicate_of`, `known_title` with `known_audience` to list it as a known issue for that audience without the sender\'s name, `clear_known`, `acknowledge` a safety observation). '
      + 'Refusals: EXTERNAL_ACCOUNT (an outsider\'s account makes none), PUBLICATION_NOT_FOUND, PUBLICATION_EXISTS, NARROWING_OFF, FEEDBACK_NOT_FOUND, CHANGE_NOT_FOUND. The same as the routes under /v1/publications.',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
    annotations: { title: 'Publications to partners', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    scope: 'memory:read',
    surfaces: ['agent'],
    input: {
      action: { type: 'string', enum: [...PUBLICATION_ACTIONS], description: 'list (the default), create, update, issue, revoke, post, feedback, feedback_update or acks.', zod: z.enum(PUBLICATION_ACTIONS) },
      id: { type: 'string', description: 'The publication id (2 to 48 lower-case letters, digits and -); every action but list.', zod: z.string().min(2).max(48) },
      title: { type: 'string', description: 'For create, update and post: the title.', zod: z.string().min(1).max(200) },
      narrowing: { type: 'boolean', description: 'For create and update: whether a credential may be narrowed and passed on.', zod: z.boolean() },
      feedback_route: { type: 'string', enum: ['direct', 'chain'], description: 'For create and update: where feedback from a narrowed credential goes.', zod: z.enum(['direct', 'chain']) },
      publications: { type: 'array', description: 'For issue: every publication the credential covers; defaults to `id`.', zod: z.array(z.string().min(2).max(48)).min(1).max(50) },
      holder_key: { type: 'string', description: 'For issue: the holder\'s Ed25519 public key, base64.', zod: z.string().max(256) },
      holder_pq_key: { type: 'string', description: 'For issue: the holder node\'s ML-DSA-65 public key, from its card, when it is a node.', zod: z.string().max(4096) },
      holder_node: { type: 'string', description: 'For issue: the holder\'s node id, when the holder is a node.', zod: z.string().max(128) },
      label: { type: 'string', description: 'For issue: who the holder is, such as the partner company\'s name.', zod: z.string().max(200) },
      tags: { type: 'object', description: `For issue: ${tagsText}`, zod: TAGS },
      may_narrow: { type: 'boolean', description: 'For issue: the holder may pass a narrower credential on; the publication must allow narrowing.', zod: z.boolean() },
      days: { type: 'number', description: 'For issue: how many days the credential holds, 1 to 730; 365 by default.', zod: z.number().int().min(1).max(730) },
      serial: { type: 'string', description: 'For revoke: the credential\'s serial.', zod: z.string().max(64) },
      kind: { type: 'string', enum: ['update', 'notice', 'safety'], description: 'For post: update (the default), notice or safety.', zod: z.enum(['update', 'notice', 'safety']) },
      text: { type: 'string', description: 'For post: the change, at most 3000 characters.', zod: z.string().max(3000) },
      version: { type: 'string', description: 'For post: the version this change makes.', zod: z.string().max(64) },
      section: { type: 'string', description: 'For post: the section it changes.', zod: z.string().max(200) },
      lang: { type: 'string', description: 'For post: the language version it changes.', zod: z.string().max(32) },
      audience: { type: 'object', description: `For post: who the change is for; none means every holder. ${tagsText}`, zod: TAGS },
      seq: { type: 'number', description: 'For acks: the number of the safety notice.', zod: z.number().int().min(1) },
      status: { type: 'string', enum: ['new', 'read', 'working', 'fixed', 'declined', 'duplicate'], description: 'For feedback: only items of this status. For feedback_update: the new status.', zod: z.enum(['new', 'read', 'working', 'fixed', 'declined', 'duplicate']) },
      item_id: { type: 'string', description: 'For feedback_update: the item.', zod: z.string().max(64) },
      reply: { type: 'string', description: 'For feedback_update: your answer, which the holder reads with its status.', zod: z.string().max(2000) },
      fixed_version: { type: 'string', description: 'For feedback_update: the version the fix is in.', zod: z.string().max(64) },
      duplicate_of: { type: 'string', description: 'For feedback_update: the item this one repeats; it counts as a confirmation of that one.', zod: z.string().max(64) },
      known_title: { type: 'string', description: 'For feedback_update: list the item as a known issue, in your own words.', zod: z.string().min(1).max(200) },
      known_audience: { type: 'object', description: `For feedback_update with known_title: who sees the known issue. ${tagsText}`, zod: TAGS },
      clear_known: { type: 'boolean', description: 'For feedback_update: take the item off the known issues.', zod: z.boolean() },
      acknowledge: { type: 'boolean', description: 'For feedback_update: acknowledge a safety observation.', zod: z.boolean() },
    },
  },
  {
    name: 'aimeat_publication_follow',
    description: 'Follow another company\'s publication from your node with the use-right credential its publisher gave you, and send feedback back. '
      + '"list" (the default) what you follow; "follow" with `publisher_url`, `publication` and `credential` (the list of signed documents you were given): the node checks it is made for this node\'s key, asks the publisher to tell it of changes, and pulls them; "read" the local copy of `publisher`/`publication` (your people and agents read this, not the publisher); "pull" the changes now; "unfollow". '
      + '"feedback" sends `text` with `kind` (bug, wish, question, praise, fix for a proposed correction, safety for a safety observation) and where it is (`version`, `section`, `lang`, `region`, `device`), or `same_as` a known issue to confirm it; "status" your own feedback\'s status and the publisher\'s reply; "known" the known issues of your audience; "ack" acknowledges safety notice `seq`; "notify" sets where change notices go (`url`, null to stop); '
      + '"narrow" makes a narrower credential for someone further down (`holder_key`, `holder_node`, `label`, `tags`, `days`, `may_narrow`, `may_send_feedback`) when the publisher allows it: give them the `credential` it answers; "revoke" ends one you narrowed (`narrowed`, its last document). '
      + 'Refusals: EXTERNAL_ACCOUNT (an outsider\'s account follows none), NOT_FOLLOWING, ALREADY_FOLLOWING (you follow a publication with that id from another publisher of the same server; unfollow it first), NOT_THIS_NODE, NOT_COVERED, CREDENTIAL_REVOKED, CREDENTIAL_EXPIRED, NARROWING_OFF, NARROWING_WIDER, SEND_NOT_ALLOWED, FEEDBACK_VIA_ISSUER, FEEDBACK_LIMIT, NOTIFY_LIMIT, REVOKE_LIMIT, PUBLICATION_ENDED (the publisher\'s account was erased; the local copy stays until "unfollow"), PUBLISHER_UNREACHABLE. The same as the routes under /v1/publications/following.',
    caller: 'agent', othersText: 'always',
    visibility: agentEverywhere,
    annotations: { title: 'Follow a publication', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    scope: 'memory:read',
    surfaces: ['agent'],
    input: {
      action: { type: 'string', enum: [...FOLLOW_ACTIONS], description: 'list (the default), follow, read, unfollow, pull, feedback, status, known, ack, notify, revoke or narrow.', zod: z.enum(FOLLOW_ACTIONS) },
      publisher_url: { type: 'string', description: 'For follow: the publisher node\'s address.', zod: z.string().max(2048) },
      publisher: { type: 'string', description: 'Every action after follow: the publisher\'s node id, as list shows it.', zod: z.string().max(128) },
      publication: { type: 'string', description: 'For follow and every action after it: the publication id.', zod: z.string().min(2).max(48) },
      credential: { type: 'array', description: 'For follow: the credential, the list of signed documents { text, signature, pq_signature } you were given.', zod: z.array(SIGNED).min(1).max(5) },
      kind: { type: 'string', description: 'For feedback: bug (the default), wish, question, praise, fix or safety.', zod: z.enum(['bug', 'wish', 'question', 'praise', 'fix', 'safety']) },
      text: { type: 'string', description: 'For feedback: what is wrong or wanted, at most 4000 characters.', zod: z.string().max(4000) },
      same_as: { type: 'string', description: 'For feedback: the id of a known issue this confirms.', zod: z.string().max(64) },
      version: { type: 'string', description: 'For feedback: the version it is about.', zod: z.string().max(64) },
      section: { type: 'string', description: 'For feedback: the section it is about.', zod: z.string().max(200) },
      lang: { type: 'string', description: 'For feedback: the language version it is about.', zod: z.string().max(32) },
      region: { type: 'string', description: 'For feedback: the country or region where it happens.', zod: z.string().max(64) },
      device: { type: 'string', description: 'For feedback: the device it is about.', zod: z.string().max(200) },
      seq: { type: 'number', description: 'For ack: the number of the safety notice.', zod: z.number().int().min(1) },
      url: { type: 'string', description: 'For notify: where the publisher sends a change notice; leave it out to stop the notices.', zod: z.string().max(2048) },
      narrowed: { type: 'object', description: 'For revoke: the last document of the credential you narrowed.', zod: SIGNED },
      holder_key: { type: 'string', description: 'For narrow: the new holder\'s Ed25519 public key, base64.', zod: z.string().max(256) },
      holder_pq_key: { type: 'string', description: 'For narrow: the new holder node\'s ML-DSA-65 public key.', zod: z.string().max(4096) },
      holder_node: { type: 'string', description: 'For narrow: the new holder\'s node id, when it is a node.', zod: z.string().max(128) },
      label: { type: 'string', description: 'For narrow: who the new holder is.', zod: z.string().max(200) },
      tags: { type: 'object', description: `For narrow: tags added to yours; every dimension of yours stays and may only narrow. ${tagsText}`, zod: TAGS },
      days: { type: 'number', description: 'For narrow: how many days it holds, at most until yours ends; 30 by default.', zod: z.number().int().min(1).max(730) },
      may_narrow: { type: 'boolean', description: 'For narrow: the new holder may narrow it again.', zod: z.boolean() },
      may_send_feedback: { type: 'boolean', description: 'For narrow: false takes feedback away from the new holder.', zod: z.boolean() },
    },
  },
] as const satisfies readonly AimeatToolDefinition[];
