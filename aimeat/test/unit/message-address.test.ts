/**
 * @file test/unit/message-address.test.ts
 * @description The address of one conversation or one message on the Messages page is formed in two
 *   places: the server (src/services/message/address.ts, the `url` of every tool and route) and the page
 *   (public/views/profile/inbox-tab/address.js, which reads it and keeps the address bar on it). The
 *   requirement is that a tool's url is the address the page uses, so the two are held together here,
 *   and what the page reads back from the server's address is the ids the server put in (TARGET-098).
 * @usage pnpm exec vitest run test/unit/message-address.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-12 — Initial (TARGET-098).
 */
import { describe, it, expect } from 'vitest';
import { conversationPath as serverPath, conversationAddress, withConversationAddress, withMessageAddresses } from '../../src/services/message/address.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { conversationPath as pagePath, readAddress, findConversation } from '../../public/views/profile/inbox-tab/address.js';

const CONV = '7782028b-2416-45a9-801c-9c30fb955d0b';
const MSG = 'b1c2d3e4-0000-4000-8000-000000000001';

/** What the page reads from an address the server formed. */
function readBack(address: string) {
    const u = new URL(address, 'https://node.example');
    return readAddress({ search: u.search, hash: u.hash });
}

describe('the address of a conversation and of a message', () => {
    it('is the same string on the server and on the page', () => {
        for (const [c, m] of [[CONV, null], [CONV, MSG], ['a b&c=d', 'x/y?z'], ['group:ä', undefined]] as Array<[string, string | null | undefined]>) {
            expect(serverPath(c, m)).toBe(pagePath(c, m));
        }
    });

    it('opens the Messages page at the conversation, with ids and nothing else', () => {
        expect(serverPath(CONV)).toBe(`/v1/profile?tab=messages&conversation=${CONV}`);
        expect(serverPath(CONV, MSG)).toBe(`/v1/profile?tab=messages&conversation=${CONV}&message=${MSG}`);
        expect(conversationAddress('https://aimeat.io/', CONV)).toBe(`https://aimeat.io/v1/profile?tab=messages&conversation=${CONV}`);
    });

    it('reads back the ids the server put in, however odd they are', () => {
        expect(readBack(conversationAddress('https://aimeat.io', CONV, MSG))).toEqual({ conversationId: CONV, messageId: MSG, fromRequest: false });
        expect(readBack(conversationAddress('https://aimeat.io', 'a b&c=d', 'x/y?z'))).toEqual({ conversationId: 'a b&c=d', messageId: 'x/y?z', fromRequest: false });
        expect(readBack(conversationAddress('https://aimeat.io', CONV))).toEqual({ conversationId: CONV, messageId: null, fromRequest: false });
    });

    it('reads the notices\' older form, #inbox/<id> and #inbox/req:<id>', () => {
        expect(readAddress({ search: '?tab=messages', hash: `#inbox/${CONV}` })).toEqual({ conversationId: CONV, messageId: null, fromRequest: false });
        expect(readAddress({ search: '', hash: `#inbox/req:${CONV}` })).toEqual({ conversationId: CONV, messageId: null, fromRequest: true });
        expect(readAddress({ search: '?tab=messages', hash: '' })).toBeNull();
        expect(readAddress({ search: '?tab=messages&conversation=', hash: '#organisms' })).toBeNull();
    });

    it('gives a row its url only when the row names a conversation', () => {
        const rows = withConversationAddress('https://n', [{ conversationId: CONV, x: 1 }, { conversationId: '', x: 2 }]);
        expect(rows[0]).toEqual({ conversationId: CONV, x: 1, url: `https://n/v1/profile?tab=messages&conversation=${CONV}` });
        expect(rows[1]).toEqual({ conversationId: '', x: 2 });
        const msgs = withMessageAddresses('https://n', null, [{ id: MSG, conversationId: CONV }, { id: 'm2' }]);
        expect(msgs[0]!.url).toBe(`https://n/v1/profile?tab=messages&conversation=${CONV}&message=${MSG}`);
        expect(msgs[1]!.url).toBeUndefined();
        expect(withMessageAddresses('https://n', 'thread', [{ id: 'm3', conversationId: 'other' }])[0]!.url).toBe('https://n/v1/profile?tab=messages&conversation=thread&message=m3');
    });

    it('finds a conversation in the person\'s own list, a folded copy included, and nothing else', () => {
        const list = [{ conversationId: 'a' }, { conversationId: 'b', folded: [{ conversationId: 'c' }] }];
        expect(findConversation(list, 'a')).toEqual({ conversationId: 'a' });
        expect(findConversation(list, 'c')).toEqual({ conversationId: 'c' });
        expect(findConversation(list, 'zzz')).toBeNull();
        expect(findConversation([], 'a')).toBeNull();
    });
});
