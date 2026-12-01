/**
 * @file test/helpers/open-sign-in-link.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Open an emailed sign-in link the way a browser and a person do since 2026-12-01.
 *   GET /v1/ghii/magic-link/open checks the link and spends nothing (a mail scanner fetches it
 *   too); a good link redirects to `/?auth_step=login_link#login_link=<token>&back=<redirect>`,
 *   and the sign-in dialog's button posts the token and the return address to
 *   POST /v1/ghii/magic-link/open, which spends it and answers what the GET used to answer.
 * @structure openSignInLink(link, opts) → Response · pressSignInLink(base, token, redirect, opts) → Response ·
 *   openInBrowser(url) → { status, location, rt }
 * @usage const opened = await openSignInLink(link, { headers: { 'User-Agent': '…' } });
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial.
 */

/** Headers a caller adds to both requests (a browser's User-Agent, a forwarded address). */
type Opts = { headers?: Record<string, string> };

/**
 * The press: the form post the dialog's button makes from the node's own front page.
 * @returns the node's answer, unfollowed (302 with Set-Cookie on success).
 */
export function pressSignInLink(base: string, token: string, redirect = '', opts: Opts = {}): Promise<Response> {
    const origin = new URL(base).origin;
    return fetch(`${origin}/v1/ghii/magic-link/open`, {
        method: 'POST',
        redirect: 'manual',
        headers: { ...opts.headers, 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin },
        body: new URLSearchParams({ token, redirect }).toString(),
    });
}

/**
 * The GET, then the press. When the GET answers anything but the hand-over to the dialog (a refused
 * link's `auth_error`, a rate limit), that answer is returned and nothing is posted.
 */
export async function openSignInLink(link: string, opts: Opts = {}): Promise<Response> {
    const got = await fetch(link, { redirect: 'manual', headers: opts.headers });
    const hash = (got.headers.get('location') ?? '').split('#')[1] ?? '';
    if (got.status !== 302 || !hash.startsWith('login_link=')) return got;
    const params = new URLSearchParams(hash);
    return pressSignInLink(link, params.get('login_link') ?? '', params.get('back') ?? '', opts);
}

/** openSignInLink with a browser's User-Agent, said as where it went and the refresh cookie it set (decoded). */
export async function openInBrowser(url: string): Promise<{ status: number; location: string; rt: string | null }> {
    const res = await openSignInLink(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
    const rt = res.headers.getSetCookie().map(c => /(?:^|;\s*)aimeat_rt=([^;]*)/.exec(c)?.[1]).find(Boolean) ?? null;
    return { status: res.status, location: res.headers.get('location') ?? '', rt: rt ? decodeURIComponent(rt) : null };
}
