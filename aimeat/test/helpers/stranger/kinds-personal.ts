/**
 * @file test/helpers/stranger/kinds-personal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds of area "personal" that are between people: a message, a thread of two people,
 *   a group chat, a broadcast, a saved person, an invitation, what two people share, a matter, a
 *   question to a helper, a room, a welcome page and an unlisted agent as a message or a contact names
 *   it. The things one person keeps for themselves are kinds-personal-2.ts, joined in here.
 *   Asked by test/e2e-stranger-personal.ts. What a route or a tool of the area answers for is in
 *   security/stranger-questions/personal.json when no kind asks it.
 * @structure peopleKinds · lastKinds · personalKinds
 * @usage await askKinds(w, personalKinds);
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { BASE } from '../harness.js';
import { registerOwner } from '../owner-login.js';
import { markEmailVerified } from '../verified-email.js';
import { pick, type Kind } from './kind.js';
import { CLOSED, makeOrganism, setAgentsHidden } from './kinds-core.js';
import { madeLike, onlyTools, ownKinds } from './kinds-personal-2.js';
import type { World } from './world.js';

const at = (w: World, who: { name: string }) => `${who.name}@${w.nodeId}`;

/** The operations that send one message, which may name a thread. */
const SENDS = ['/v1/messages', '/v1/messages/as-owner'];
const AGENT_ROUTE = { what: /^POST \/v1\/messages\/as-owner$/, why: 'An agent sends here for its owner: alice in person is refused before the message is read.' };
/** The routes that name a person's welcome page. */
const isPage = (p: string) => p === '/v1/portfolio/data/{username}' || p.startsWith('/v1/portfolio/{username}/');

export const peopleKinds: Kind[] = [
    {
        name: 'direct message',
        make: async (w) => {
            await w.post('/v1/contacts', w.alice.token, { contact_id: at(w, w.dave) });
            const key = `voice/${w.S}.webm`;
            await w.post('/v1/storage', w.dave.token, { key, data: Buffer.from('RIFF-voice').toString('base64'), mime_type: 'audio/webm', visibility: 'private' });
            const { message } = await w.post('/v1/messages', w.dave.token, {
                to: w.aliceAt, body: `A message, ${w.word}.`,
                attachments: [{ id: 'voice1', storage_key: key, mime: 'audio/webm', size: 10, name: 'voice.webm', kind: 'audio', transcript: { text: w.word } }],
            });
            w.memo.set('pairThread', message.conversationId);
            return { real: message.id, made: randomUUID() };
        },
        under: (p) => p.startsWith('/v1/messages/{id}'),
        params: (_w, id) => ({ id, attId: 'voice1' }),
        query: () => ({ reaction: '👍' }),
        body: () => ({ reaction: '👍' }),
        args: onlyTools(/^aimeat_dm_/, ['message_id'], () => ({ reaction: '👍' })),
        read: (w) => `/v1/messages/conversations/${w.memo.get('pairThread')}`,
    },
    {
        // The id of a thread of two people is a hash of their two addresses, so anybody can compute it.
        name: 'thread of two people',
        make: async (w) => {
            const { message } = await w.post('/v1/messages', w.alice.token, { to: at(w, w.dave), body: `To dave, ${w.word}.` });
            await w.post('/v1/messages', w.dave.token, { to: w.aliceAt, body: `To alice, ${w.word}.`, conversation_id: message.conversationId });
            return { real: message.conversationId, made: randomBytes(16).toString('hex') };
        },
        under: (p, m) => p.startsWith('/v1/messages/conversations/{conversationId}') || p === '/v1/messages/agent-thread/{conversationId}' || (m === 'post' && SENDS.includes(p)),
        params: (_w, id) => ({ conversationId: id }),
        fill: (w, id) => Object.fromEntries(SENDS.map((p) => [`POST ${p}`, { body: { to: at(w, w.dave), body: 'Hello.', conversation_id: id } }])),
        args: (w, props, id, tool) => {
            if (!/^aimeat_dm_(?!group)/.test(tool)) return null;
            const many = 'conversation_ids' in props ? { conversation_ids: [id] } : null;
            const one = pick(props, id, ['conversation_id']);
            return (many && { ...many, ...('restore' in props ? { restore: true } : {}) }) ?? (one && { ...one, ...('to' in props ? { to: at(w, w.dave) } : {}), ...('body' in props ? { body: 'Hello.' } : {}) });
        },
        read: (_w, id) => `/v1/messages/conversations/${id}`,
        blind: [
            { what: /^POST \/v1\/messages$/, why: 'A message goes out under any thread id: the answer names the id the sender gave.' },
            AGENT_ROUTE,
        ],
    },
    {
        name: 'group chat',
        make: async (w) => {
            const g = await w.post('/v1/messages/groups', w.alice.token, { members: [at(w, w.dave)], subject: `Closed chat ${w.word}`, body: `First, ${w.word}.` });
            if (g.invited?.length) await w.post(`/v1/messages/groups/${g.conversation_id}/invitation`, w.dave.token, { accept: true });
            await w.post('/v1/messages', w.dave.token, { to: `group:${g.conversation_id}`, body: `Second, ${w.word}.`, conversation_id: g.conversation_id });
            return { real: g.conversation_id, made: randomUUID() };
        },
        under: (p, m) => (p.startsWith('/v1/messages/groups/{conversationId}') && !/\/(leave|invitation)$/.test(p)) || p.startsWith('/v1/messages/conversations/{conversationId}')
            || p === '/v1/messages/agent-thread/{conversationId}' || (m === 'post' && SENDS.includes(p)),
        params: (_w, id) => ({ conversationId: id }),
        fill: (w, id) => ({
            ...Object.fromEntries(SENDS.map((p) => [`POST ${p}`, { body: { to: `group:${id}`, body: 'Hello.', conversation_id: id } }])),
            'POST /v1/messages/groups/{conversationId}/members': { body: { add: [at(w, w.operator)] } },
        }),
        args: onlyTools(/^aimeat_dm_/, ['conversation_id'], (w, _id, tool) => (tool.includes('group') ? { add: [at(w, w.bob)] } : { body: 'Hello.' })),
        read: (_w, id) => `/v1/messages/conversations/${id}`,
        blind: [AGENT_ROUTE],
    },
    {
        name: 'group chat alice is invited to',
        make: async (w) => {
            // From somebody alice does not know: she is in the group of a person she knows at once.
            const unknown = await registerOwner(BASE, `spi${w.S}`);
            const g = await w.post('/v1/messages/groups', unknown.token, { members: [w.aliceAt], subject: `Closed chat four ${w.word}`, body: `First, ${w.word}.` });
            return { real: g.conversation_id, made: randomUUID() };
        },
        under: (p) => p === '/v1/messages/groups/{conversationId}/invitation', params: (_w, id) => ({ conversationId: id }), body: () => ({ accept: true }), args: () => null,
        read: () => '/v1/messages/groups/invitations',
    },
    {
        // Of its own, because alice leaves it when the suite asks her.
        name: 'group chat to leave',
        make: async (w) => {
            const g = await w.post('/v1/messages/groups', w.alice.token, { members: [at(w, w.dave)], subject: `Closed chat three ${w.word}`, body: `First, ${w.word}.` });
            return { real: g.conversation_id, made: randomUUID() };
        },
        under: (p) => p === '/v1/messages/groups/{conversationId}/leave', params: (_w, id) => ({ conversationId: id }), args: () => null,
        read: (_w, id) => `/v1/messages/conversations/${id}`,
    },
    {
        // The same thread named beside a person, which is how a reply is sent.
        name: 'group chat named beside a person',
        make: async (w) => {
            const g = await w.post('/v1/messages/groups', w.alice.token, { members: [at(w, w.dave)], subject: `Closed chat two ${w.word}`, body: `First, ${w.word}.` });
            return { real: g.conversation_id, made: randomUUID() };
        },
        under: (p, m) => m === 'post' && SENDS.includes(p),
        params: () => ({}),
        body: (w, id) => ({ to: at(w, w.dave), body: 'Hello.', conversation_id: id }),
        args: onlyTools(/^aimeat_dm_(send|ask)/, ['conversation_id'], (w) => ({ to: at(w, w.dave), body: 'Hello.' })),
        read: (_w, id) => `/v1/messages/conversations/${id}`,
        blind: [AGENT_ROUTE],
    },
    {
        name: 'broadcast',
        make: async (w) => ({
            real: (await w.post('/v1/messages/broadcast', w.alice.token, { to: [at(w, w.dave)], mode: 'broadcast', body: `To many, ${w.word}.` })).broadcast_id,
            made: randomUUID(),
        }),
        under: (p) => p === '/v1/messages/broadcast/{id}', params: (_w, id) => ({ id }),
        args: onlyTools(/broadcast_summary/, ['broadcast_id']),
        read: (_w, id) => `/v1/messages/broadcast/${id}`,
    },
    {
        // The group is alice's own, so a stranger who names it as the audience must meet a missing one.
        name: 'sharing group as an audience',
        make: async (w) => {
            const real: string = (await w.post('/v1/groups', w.alice.token, { name: `Closed audience ${w.word}`, description: 'x', members: [{ identifier: at(w, w.dave), identifier_type: 'ghii' }] })).group.id;
            return { real, made: randomUUID() };
        },
        under: (p, m) => m === 'post' && ['/v1/messages/broadcast', '/v1/memory', '/v1/memory/files', '/v1/storage', '/v1/storage/upload/init'].includes(p),
        params: () => ({}),
        fill: (w, id) => ({
            'POST /v1/messages/broadcast': { body: { group_id: id, mode: 'broadcast', body: 'Hello.' } },
            'POST /v1/memory': { body: { key: `aud.${w.S}`, value: { a: 1 }, visibility: 'group', group_id: id } },
            'POST /v1/memory/files': { body: { key: `aud/${w.S}.txt`, content: 'eA==', mime_type: 'text/plain', visibility: 'group', group_id: id } },
            'POST /v1/storage': { body: { key: `aud/${w.S}.txt`, data: 'eA==', mime_type: 'text/plain', visibility: 'group', group_id: id } },
            'POST /v1/storage/upload/init': { body: { key: `aud/${w.S}.bin`, mime_type: 'text/plain', chunk_size: 1024 * 1024, total_chunks: 1, visibility: 'group', group_id: id } },
        }),
        args: () => null,
        read: (_w, id) => `/v1/groups/${id}`,
    },
    {
        name: 'saved person',
        make: async (w) => {
            const saved = await w.post('/v1/contacts', w.alice.token, { name: `Person ${w.word}`, email: `p${w.S}@example.com`, note: w.word });
            return { real: saved.contact_id, made: madeLike(saved.contact_id) };
        },
        under: (p) => p === '/v1/contacts/{contactId}' || p === '/v1/contacts/handles' || p.startsWith('/v1/messages/contacts/{contactId}'),
        params: (_w, id) => ({ contactId: id }),
        body: (_w, id) => ({ contact_id: id, note: 'mine' }),
        args: onlyTools(/^aimeat_contact_/, ['contact_id']),
        read: (w) => `/v1/contacts?q=p${w.S}`,
        blind: [
            { what: /^POST \/v1\/messages\/contacts\/\{contactId\}\/block$/, why: 'A person may block any address, one they saved or one they never saw.' },
            { what: /^POST \/v1\/contacts\/handles$/, why: 'It answers an app on its own origin only, and this node has no app origins; e2e-contact-picker.ts asks it there.' },
        ],
    },
    {
        name: 'invitation by email',
        make: async (w) => {
            const real: string = (await w.post('/v1/contacts/invite', w.alice.token, { email: `i${w.S}@example.com`, message: w.word })).invitation.id;
            await w.post('/v1/contacts', w.alice.token, { name: 'Invited', email: `i${w.S}@example.com` });
            return { real, made: randomUUID() };
        },
        under: (p) => p === '/v1/contacts/invite/cancel', params: () => ({}), body: (_w, id) => ({ invitation_id: id }),
        args: onlyTools(/^aimeat_contact_invite_cancel/, ['invitation_id']),
        read: (w) => `/v1/contacts?include=invites&q=i${w.S}`,
    },
    {
        name: 'what two people share', inPublic: true,
        make: async (w) => {
            const org = await makeOrganism(w, `Shared by two ${w.word}`, CLOSED);
            await w.post(`/v1/organisms/${org}/invitations`, w.alice.token, { invitee: w.dave.name });
            await w.post(`/v1/organisms/${org}/invitations/accept`, w.dave.token, {});
            return { real: at(w, w.dave), made: `nosuch${w.S}@${w.nodeId}`, also: [w.dave.name, `nosuch${w.S}`] };
        },
        under: (p) => p === '/v1/contacts/{contactId}/together', params: (_w, id) => ({ contactId: id }),
        args: () => null,
        read: (_w, id) => `/v1/contacts/${encodeURIComponent(id)}/together`,
    },
    {
        name: 'matter',
        make: async (w) => {
            const m = await w.post('/v1/matters', w.alice.token, {
                with: w.dave.name, title: `Closed matter ${w.word}`, goal: w.word, points: [{ kind: 'question', text: `${w.word}?` }], note: w.word,
            });
            return { real: m.id, made: madeLike(m.id) };
        },
        under: (p) => p.startsWith('/v1/matters/{id}'), params: (_w, id) => ({ id }), body: () => ({ action: 'add', kind: 'info', text: 'x' }),
        args: onlyTools(/^aimeat_matter$/, ['id'], (w) => ({ with: w.carol.name, title: 'x', goal: 'x', text: 'x', kind: 'info', summary: 'x', rev: 1, reason: 'x', note: 'x' })),
        read: (_w, id) => `/v1/matters/${id}`,
    },
    {
        name: 'question to a helper',
        make: async (w) => {
            await w.post('/v1/help/me', w.dave.token, { helper: true, topics: [`topic${w.S}`] }, 'PUT');
            const { question } = await w.post('/v1/help/questions', w.alice.token, { question: `A question, ${w.word}.`, topics: [`topic${w.S}`] });
            w.memo.set('helpThread', question.conversation_ids[0]);
            return { real: question.id, made: madeLike(question.id) };
        },
        under: (p) => p.startsWith('/v1/help/questions/{id}') && !p.endsWith('/respond'), params: (_w, id) => ({ id }),
        fill: () => ({ 'POST /v1/help/questions/{id}/close': { body: { action: 'extend', days: 3 } } }),
        args: onlyTools(/^aimeat_help_/, ['question_id'], () => ({ answer: 'x', days: 3 })),
        read: () => '/v1/help/inbox',
    },
    {
        name: 'question a helper was asked',
        make: async (w) => {
            await w.post('/v1/help/me', w.alice.token, { helper: true, topics: [`asked${w.S}`] }, 'PUT');
            const { question } = await w.post('/v1/help/questions', w.dave.token, { question: `A question to alice, ${w.word}.`, people: [w.alice.name] });
            return { real: question.id, made: madeLike(question.id) };
        },
        under: (p) => p === '/v1/help/questions/{id}/respond', params: (_w, id) => ({ id }), body: () => ({ answer: 'x' }), args: () => null,
        read: () => '/v1/help/inbox',
    },
    {
        // After the question itself: the thread it opened, asked for the question behind it.
        name: 'thread of a question',
        make: async (w) => {
            const { question } = await w.post('/v1/help/questions', w.alice.token, { question: `Another question, ${w.word}.`, topics: [`topic${w.S}`] });
            return { real: question.conversation_ids[0], made: randomBytes(16).toString('hex') };
        },
        under: (p) => p === '/v1/help/threads/{conversationId}', params: (_w, id) => ({ conversationId: id }), args: () => null,
        read: (_w, id) => `/v1/help/threads/${id}`,
    },
    {
        name: 'helper whom only their organisms may ask',
        make: async (w) => {
            await w.post('/v1/help/me', w.alice.token, { helper: true, topics: [w.word], audience: 'organisms' }, 'PUT');
            // Whether an account exists is public, so the other name is an account that helps nobody.
            return { real: w.alice.name, made: w.operator.name };
        },
        under: (p, m) => p === '/v1/help/questions' && m === 'post', params: () => ({}),
        body: (_w, id) => ({ question: 'Can you help me?', people: [id] }),
        args: (_w, _props, id, tool) => (tool === 'aimeat_help_ask' ? { question: 'Can you help me?', people: [id] } : null),
        read: () => '/v1/help/me',
        blind: [{ what: /^POST \/v1\/help\/questions$/, why: 'Alice is the helper here, and nobody asks a question to themselves.' }],
    },
    {
        name: 'person who shows their presence to nobody',
        make: async (w) => {
            await w.post('/v1/presence/me', w.alice.token, { mode: 'manual', manual_status: 'busy', visibility: 'nobody' }, 'PUT');
            return { real: w.aliceAt, made: `nosuch${w.S}@${w.nodeId}` };
        },
        under: (p) => p === '/v1/presence/{ghii}', params: (_w, id) => ({ ghii: id }), args: () => null,
        read: () => '/v1/presence/me',
    },
    {
        name: 'email address with an account',
        make: async (w) => {
            const email = `e${w.S}@example.com`;
            await registerOwner(BASE, `spe${w.S}`, { body: { email } });
            await markEmailVerified(`spe${w.S}`, email);
            return { real: email, made: `f${w.S}@example.com` };
        },
        under: (p) => p === '/v1/contacts/invite' || p === '/v1/contacts/resolve', params: () => ({}), body: (_w, id) => ({ email: id }),
        args: onlyTools(/^aimeat_contact_(invite|resolve_email)$/, ['email']),
        read: () => '/v1/contacts',
        // services/contact/invitations.ts: "AN INVITATION IS AN ADDRESS LOOKUP. Its answer says whether the
        // address has an account here (ALREADY_HERE), so it draws on the account's lookups".
        designed: [
            { what: /: POST \/v1\/contacts\/resolve$/, why: 'services/contacts.ts: "EXACT-match email → local owner (privacy-preserving hash equality; no enumeration)", counted by the account\'s lookups.' },
            { what: /: POST \/v1\/contacts\/invite$/, why: 'services/contact/invitations.ts: the answer says whether the address has an account here, and draws on the account\'s lookups.' },
            { what: /: aimeat_contact_resolve_email/, why: 'The same function as POST /v1/contacts/resolve, with the same lookups.' },
            { what: /: aimeat_contact_invite/, why: 'The same function as POST /v1/contacts/invite, with the same lookups.' },
        ],
    },
    {
        name: 'room',
        make: async (w) => ({
            real: (await w.post('/v1/realtime/rooms', w.alice.token, { app_type: 'chess', name: `Closed room ${w.word}`, is_public: false })).id, made: randomUUID(),
        }),
        under: (p) => p.startsWith('/v1/realtime/rooms/{roomId}'), params: (_w, id) => ({ roomId: id, peerId: 'peer1' }), args: () => null,
        read: (_w, id) => `/v1/realtime/rooms/${id}`,
        designed: [
            { what: /: GET \/v1\/realtime\/rooms\/\{roomId\}$/, why: 'The id of a room is the invitation to it: whoever holds it reads the room, and no list gives it (e2e-stranger-answers.ts).' },
            { what: /: DELETE \/v1\/realtime\/rooms\/\{roomId\}$/, why: 'Whoever holds the id knows the room, so ending it says that only its maker may.' },
            { what: /: DELETE \/v1\/realtime\/rooms\/\{roomId\}\/peers\/\{peerId\}$/, why: 'Whoever holds the id knows the room, so removing a peer says who may.' },
        ],
    },
    {
        name: 'welcome page switched off',
        make: async (w) => {
            await w.post('/v1/portfolio/upload', w.alice.token, { html: `<!DOCTYPE html><html><head><title>${w.word}</title></head><body>${w.word}</body></html>` }, 'PUT');
            await w.post('/v1/portfolio/config', w.alice.token, { enabled: false }, 'PUT');
            return { real: w.alice.name, made: `nosuch${w.S}` };
        },
        under: isPage, params: (_w, id) => ({ username: id }), args: () => null,
        read: () => '/v1/portfolio/config',
        blind: [
            { what: /^GET \/v1\/portfolio\/data\/\{username\}$/, why: 'A page that is off is closed at its address to its owner too, who manages it at /v1/portfolio/config.' },
            { what: /^GET \/v1\/portfolio\/\{username\}\/access-request$/, why: 'A page that is off takes no request for access, from its owner either.' },
        ],
    },
    {
        name: 'welcome page of an organism\'s members', inPublic: true,
        make: async (w) => {
            const org = await makeOrganism(w, `Page readers ${w.word}`, CLOSED);
            await w.post('/v1/portfolio/config', w.alice.token, { enabled: true, access: `organism:${org}` }, 'PUT');
            return { real: w.alice.name, made: `nosuch${w.S}` };
        },
        under: isPage, params: (_w, id) => ({ username: id }), args: () => null,
        read: () => '/v1/portfolio/config',
        // routes/portfolio.ts: "a person the page refuses because it is opened to one organism's members
        // asks that organism's owners for access". The page is on, so its address says that it is there.
        designed: [
            { what: /: GET \/v1\/portfolio\/data\/\{username\}$/, why: 'The page is open to some, and says to the others whom it opens for, so that they can ask.' },
            { what: /: POST \/v1\/portfolio\/\{username\}\/open$/, why: 'The address of a page that is on leads to the page, which asks who comes.' },
            { what: /: GET \/v1\/portfolio\/\{username\}\/access-request$/, why: 'A person the page refuses reads here whom they ask for access.' },
            { what: /: POST \/v1\/portfolio\/\{username\}\/access-request$/, why: 'A person the page refuses asks the organism\'s owners for access here.' },
        ],
    },
];

/** Asked last: the node's switch that hides an unlisted agent stays on after the first of them. */
const lastKinds: Kind[] = [
    {
        name: 'unlisted agent by its address',
        make: async (w) => {
            await w.post(`/v1/agents/${encodeURIComponent(w.aliceAgent.gaii)}/tags`, w.alice.token, { tags: ['unlisted'] }, 'PATCH');
            await setAgentsHidden(w, true);
            const nobody = `n${w.aliceAgent.name.slice(1).split('').reverse().join('')}`;
            return { real: w.aliceAgent.gaii, made: `${nobody}#${w.aliceAt}`, also: [w.aliceAgent.name, nobody] };
        },
        under: (p, m) => (m === 'post' && (p === '/v1/contacts' || p === '/v1/messages/groups' || SENDS.includes(p))) || p.startsWith('/v1/messages/contacts/{contactId}')
            || p.startsWith('/v1/messages/requests/{contactId}') || p === '/v1/contacts/{contactId}/together' || p === '/v1/presence/{ghii}',
        params: (_w, id) => ({ contactId: id, ghii: id }),
        body: (_w, id) => ({ contact_id: id, to: id, body: 'Hello.' }),
        fill: (_w, id) => ({ 'POST /v1/messages/groups': { body: { members: [id], subject: 'x', body: 'x' } }, 'POST /v1/contacts': { body: { contact_id: id } } }),
        args: (_w, props, id, tool) => (tool === 'aimeat_contact_add' ? { contact_id: id } : tool === 'aimeat_dm_group_create' ? { members: [id], subject: 'x', body: 'x' }
            : /^aimeat_dm_(send|ask)/.test(tool) ? { ...pick(props, id, ['to']), body: 'Hello.' } : null),
        read: (w) => `/v1/agents/${encodeURIComponent(w.aliceAgent.gaii)}`,
        blind: [
            AGENT_ROUTE,
            { what: /^GET \/v1\/contacts\/\{contactId\}\/together$/, why: 'It is read for a person, and refuses every address of an agent before it looks it up.' },
        ],
    },
];

export const personalKinds: Kind[] = [...peopleKinds, ...ownKinds, ...lastKinds];
