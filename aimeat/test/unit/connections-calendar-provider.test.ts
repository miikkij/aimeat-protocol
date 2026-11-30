/**
 * @file connections-calendar-provider.test.ts
 * @description The read-only Google Calendar provider (`google-calendar`) and the resource names
 *   discovery shows for every provider that can be read.
 *
 *   What is pinned here, and why each one fails silently if it is wrong:
 *
 *   1. ONE SCOPE, AND IT ONLY READS. `calendar.readonly` and nothing else: a write scope that is
 *      never requested cannot be misused, and the consent screen then says "see your calendars".
 *   2. THE NODE BUILDS THE URL. A caller supplies a time window and a count; the host and the path
 *      (`calendars/primary/events`) are fixed, so no parameter can send the token anywhere else or
 *      open another person's calendar.
 *   3. A BAD DATE IS REFUSED WITH A SENTENCE, before any request goes out; a silly count is clamped
 *      to 1..250 rather than refused, as the mail resources do.
 *   4. DISCOVERY NAMES WHAT CAN BE READ. A client that looks for a calendar finds `events` in the
 *      provider's `resources` list; a provider that only publishes or sends lists none.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connections-calendar-provider.test.ts
 * @version-history
 *   v1.1.0 — 2026-11-30 — The config names google-calendar in connectGoogleServices, which an offered calendar now needs.
 *   v1.0.0 — 2026-11-28 — Initial.
 */

import { describe, it, expect } from 'vitest';
import { buildOutboundProviders, findProvider, listProviderMeta } from '../../src/services/connections/providers.js';
import type { AimeatConfig } from '../../src/config.js';

function cfg(over: Partial<AimeatConfig> = {}): AimeatConfig {
    return {
        connectionsEnabled: true,
        connectGoogleClientId: 'g-id',
        connectGoogleClientSecret: 'g-secret',
        // The node's Google app offers the calendar; unset would offer no Google service.
        connectGoogleServices: ['google-calendar'],
        connectMicrosoftClientId: 'ms-id',
        connectMicrosoftClientSecret: 'ms-secret',
        connectMicrosoftTenant: 'common',
        connectLinkedinClientId: '',
        connectLinkedinClientSecret: '',
        connectXClientId: '',
        connectXClientSecret: '',
        connectRedirectUri: '',
        connectFakeBaseUrl: '',
        ...over,
    } as unknown as AimeatConfig;
}

const get = (id: string, over: Partial<AimeatConfig> = {}) => {
    const p = findProvider(buildOutboundProviders(cfg(over)), id);
    if (!p) throw new Error(`no provider ${id}`);
    return p;
};

const READ = 'https://www.googleapis.com/auth/calendar.readonly';
const EVENTS = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

describe('google-calendar is a read-only provider on the Google client', () => {
    it('is enabled by the same Google client Gmail uses, and off without it', () => {
        const p = get('google-calendar');
        expect(p.enabled).toBe(true);
        expect(p.client).toEqual(get('google-mail').client);
        const bare = get('google-calendar', { connectGoogleClientId: '', connectGoogleClientSecret: '' } as never);
        expect(bare.enabled).toBe(false);
        expect(bare.disabledReason).toContain('AIMEAT_CONNECT_GOOGLE_CLIENT_ID');
        const off = get('google-calendar', { connectionsEnabled: false } as never);
        expect(off.enabled).toBe(false);
        expect(off.disabledReason).toContain('AIMEAT_CONNECTIONS_ENABLED');
    });

    it('asks for calendar.readonly and nothing else, with offline access and PKCE like Gmail', () => {
        const p = get('google-calendar');
        expect(p.scopes).toEqual([READ]);
        expect(p.scopes.some((s) => /calendar(\.events)?$/.test(s))).toBe(false);
        expect(p.offlineAccess).toBe(true);
        expect(p.pkce).toBe(get('google-mail').pkce);
        expect(p.endpoints(null)).toEqual(get('google-mail').endpoints(null));
    });

    it('can read events and nothing else: no publish, no send, no write resources', () => {
        const p = get('google-calendar');
        expect(p.capabilities).toEqual(['read-events']);
        expect(Object.keys(p.resources ?? {})).toEqual(['events']);
        expect(p.resources!.events.requiresScopes).toEqual([READ]);
        expect(p.writeResources).toBeUndefined();
    });
});

describe('the events URL is built by the node from a time window and a count', () => {
    const events = () => get('google-calendar').resources!.events;

    it('reads the primary calendar between two times, one event per occurrence, in start order', () => {
        const u = new URL(events().url({ from: '2026-12-01T00:00:00Z', to: '2026-12-08T00:00:00Z', limit: 100 }, null));
        expect(`${u.origin}${u.pathname}`).toBe(EVENTS);
        expect(u.searchParams.get('timeMin')).toBe('2026-12-01T00:00:00.000Z');
        expect(u.searchParams.get('timeMax')).toBe('2026-12-08T00:00:00.000Z');
        expect(u.searchParams.get('singleEvents')).toBe('true');
        expect(u.searchParams.get('orderBy')).toBe('startTime');
        expect(u.searchParams.get('maxResults')).toBe('100');
    });

    it('takes an offset time and a bare date, and passes Google the same instant', () => {
        const u = new URL(events().url({ from: '2026-12-01T09:00:00+02:00', to: '2026-12-02' }, null));
        expect(u.searchParams.get('timeMin')).toBe('2026-12-01T07:00:00.000Z');
        expect(u.searchParams.get('timeMax')).toBe('2026-12-02T00:00:00.000Z');
    });

    it('refuses a value that is not an ISO date, with a sentence that names the field', () => {
        for (const bad of ['tomorrow', '2026-13-01', '12/01/2026', 'x'.repeat(50), 17, true]) {
            expect(() => events().url({ from: bad, to: '2026-12-08T00:00:00Z' }, null)).toThrow(/from/);
            expect(() => events().url({ from: '2026-12-01T00:00:00Z', to: bad }, null)).toThrow(/to/);
        }
    });

    it('refuses a window that ends before it starts', () => {
        expect(() => events().url({ from: '2026-12-08T00:00:00Z', to: '2026-12-01T00:00:00Z' }, null)).toThrow(/before/);
    });

    it('clamps the count to 1..250 and uses 100 when none is given', () => {
        const max = (limit: unknown) => new URL(events().url({ from: '2026-12-01', to: '2026-12-08', limit }, null))
            .searchParams.get('maxResults');
        expect(max(undefined)).toBe('100');
        expect(max('lots')).toBe('100');
        expect(max(5000)).toBe('250');
        expect(max(0)).toBe('1');
        expect(max(-7)).toBe('1');
        expect(max(12.9)).toBe('12');
    });

    it('never lets a parameter name the host or another calendar', () => {
        const u = new URL(events().url({
            from: '2026-12-01', to: '2026-12-08',
            calendar: '../../evil.example', calendarId: 'someone-else@example.com',
            host: 'evil.example', url: 'https://evil.example/steal', path: '/x',
        }, null));
        expect(u.host).toBe('www.googleapis.com');
        expect(u.pathname).toBe('/calendar/v3/calendars/primary/events');
        expect(u.toString()).not.toContain('evil');
        expect(u.toString()).not.toContain('someone-else');
    });

    it('carries a page token on, cut to a sane length', () => {
        const u = new URL(events().url({ from: '2026-12-01', to: '2026-12-08', page_token: 'p'.repeat(500) }, null));
        expect(u.searchParams.get('pageToken')).toBe('p'.repeat(200));
    });
});

describe('discovery names what can be read from each provider', () => {
    const meta = () => listProviderMeta(buildOutboundProviders(cfg()));

    it('lists the calendar with its events resource beside its read-events capability', () => {
        const cal = meta().find((p) => p.id === 'google-calendar');
        expect(cal).toBeDefined();
        expect(cal!.capabilities).toEqual(['read-events']);
        expect(cal!.resources).toEqual(['events']);
    });

    it('gives every provider its resource names, and an empty list to one that cannot be read', () => {
        const providers = buildOutboundProviders(cfg());
        for (const m of meta()) {
            const p = findProvider(providers, m.id)!;
            expect(m.resources).toEqual(Object.keys(p.resources ?? {}));
        }
        const byId = Object.fromEntries(meta().map((m) => [m.id, m.resources]));
        expect(byId['google-mail']).toEqual(['messages', 'message', 'attachment', 'profile', 'sendAs']);
        expect(byId['google-mail-send']).toEqual([]);
        expect(byId.youtube).toEqual([]);
    });
});
