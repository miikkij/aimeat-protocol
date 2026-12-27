/**
 * @file src/routes/ghii/login-link-open.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/ghii/magic-link/open: the address an emailed sign-in link points at. It
 *   checks the link and spends nothing; a good link goes to the front page
 *   (`/?auth_step=login_link#login_link=<token>&back=<redirect>`), where the sign-in dialog shows
 *   one button that posts the token back. POST /v1/ghii/magic-link/open, that press, spends
 *   the link, opens an owner session the way a Google or Entra sign-in does (refresh cookie, then the
 *   SPA boots signed in), and redirects to the place the link was asked from: the `redirect` it
 *   carries, when loginReturnTarget() (services/sign-in-mail/login-link.ts) accepts it here, on open, and the
 *   node's front page otherwise. A refused link redirects to the front page with
 *   `auth_error=<CODE>`, the same query parameter the OAuth callback uses, whatever address it
 *   carries.
 *
 *   Before 2026-09-29 the emailed link pointed at GET /v1/ghii/magic-link/verify, which answers JSON
 *   with an agent token and private keys: correct for a program, and raw JSON for a person clicking
 *   the link in their mail. That endpoint is unchanged; only the emailed address moved here.
 *
 *   TWO-STEP SIGN-IN. On an account with TOTP armed the link opens no session: it leaves a
 *   five-minute ticket and sends the browser to the front page's code view, and
 *   POST /v1/ghii/magic-link/second-factor opens the session when the code is right
 *   (login-link-second-factor.ts).
 *
 *   WHY TWO STEPS. A mail scanner (a corporate mail filter, a link preview) fetches every link in a
 *   message before the person opens it. When the GET spent the link, the scanner got the session and
 *   the account's first sign-in, and the person got "this link has already been used". Scanners
 *   fetch; they do not post a form, so the spend waits for the person's press.
 * @version-history
 *   2026-12-25 — The GET answers the link's account as JSON to a request that accepts JSON and no HTML,
 *     so the page that asks for the press names the account (security review portion 55).
 *   2026-12-15 — A link for an account whose home is another node redirects with
 *     ?auth_error=SIGN_IN_AT_HOME and opens no session (services/owner/session.ts refuseSignIn; coherence C1).
 *   2026-12-15 — "TOTP armed" is asked with twoStepArmed (services/passkeys/passkeys.ts), the one test, not written inline (coherence R13).
 *   2026-12-10 — The rate limit reads its setting (rate_limits.sign_in; config/usage-limits.ts), so the operator can change it; the default is unchanged.
 *   v1.6.0 — 2026-12-01 — The GET checks the link and hands it to the front page's sign-in dialog;
 *     POST /v1/ghii/magic-link/open, a form post from that page, spends it and signs in. A POST
 *     from another origin is refused.
 *   v1.5.0 — 2026-11-08 — A code key's first sign-in by the link goes to the sign-in details screen
 *     first, and the key stops being the password (secaudit2026nov08 round 14).
 *   v1.4.0 — 2026-11-02 — On an account the required two-step policy covers and that has no TOTP, the
 *     link opens no session: a setup token and the front page's enrolment step,
 *     `?auth_step=two_step_setup#two_step=<token>` (login-two-step.ts; IT review).
 *   v1.3.0 — 2026-10-09 — An account with two-step sign-in gets no session from the link alone: a
 *     ticket and the code view instead (secaudit 2026-10-09, S1).
 *   v1.2.0 — 2026-10-05 — The return address is checked after the redeem, against the account it
 *     signed in: an app address must be the account's own app or one it holds a grant for (secaudit
 *     2026-10, WEB-3).
 *   v1.1.0 — 2026-09-29 — The link returns to the place it was asked from. The address is checked
 *     here, before the token is spent, because the link in a mailbox can be edited.
 *   v1.0.0 — 2026-09-29 — Initial (install packages: users created at install can sign in).
 */
import type { Response, Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { signInRefusalOf } from '../../services/owner/session.js';
import { establishForGhii } from '../../services/sso/external-login.js';
import { checkLoginLink, loginReturnTarget, redeemLoginLink } from '../../services/sign-in-mail/login-link.js';
import { startLinkSecondFactor, registerLoginLinkSecondFactorRoute } from './login-link-second-factor.js';
import { twoStepCovers } from '../../services/sign-in/sign-in-policy.js';
import { twoStepArmed } from '../../services/account-facts/two-step.js';
import { twoStepSetupRedirect } from './login-two-step.js';
import { error, success } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { usageLimitOptions } from '../../config/usage-limits.js';
import { logger } from '../../utils/logger.js';
import { MagicLinkOpenPressSchema, validateBody } from '../../models/schemas.js';

export function registerLoginLinkOpenRoute(router: Router, config: AimeatConfig, storage: Storage): void {
    const limit = rateLimit(usageLimitOptions(config, 'signIn', { keyBy: 'ip' }));
    const failTo = (res: Response, code: string) => res.redirect(`${config.baseUrl}/?auth_error=${encodeURIComponent(code)}`);

    // The address in the mail. It checks the link and spends nothing: a mail scanner fetches every
    // link in a message before the person does, and a GET that signed in gave the scanner the
    // session and left the person a spent link (2026-12-01). A good link goes on to the front page,
    // whose sign-in dialog asks for one press that posts it back here. The token and the return
    // address travel in the fragment, which no server log or Referer header carries.
    router.get('/v1/ghii/magic-link/open', limit, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        res.set('Referrer-Policy', 'no-referrer');
        const token = typeof req.query.token === 'string' ? req.query.token : '';
        // The page that asks for the press also asks here which account the link signs in to. It asks
        // the node, because anybody can write the page's address with a name of their own choice in it.
        const accept = req.get('accept') ?? '';
        const wantsJson = accept.includes('application/json') && !accept.includes('text/html');
        res.vary('Accept');
        try {
            const checked = await checkLoginLink(storage, config, token);
            if (wantsJson) {
                if (checked.ok) res.json(success(config.nodeId, { account: checked.account }));
                else res.status(400).json(error(config.nodeId, checked.code, 'This sign-in link does not sign anybody in: it is used, expired or not valid for its account.'));
                return;
            }
            if (!checked.ok) { failTo(res, checked.code); return; }
            const back = typeof req.query.redirect === 'string' && req.query.redirect ? `&back=${encodeURIComponent(req.query.redirect)}` : '';
            res.redirect(`${config.baseUrl}/?auth_step=login_link#login_link=${encodeURIComponent(token)}${back}`);
        } catch (err) {
            logger.error('login link check failed', { error: String(err) });
            failTo(res, 'LOGIN_LINK_FAILED');
        }
    });

    // The person's press: a form post from the node's own front page, with the token and the
    // return address the GET handed on. This is where the link is spent and the session opened.
    router.post('/v1/ghii/magic-link/open', limit, validateBody(MagicLinkOpenPressSchema, config.nodeId), async (req, res) => {
        const fail = (code: string) => failTo(res, code);
        res.set('Cache-Control', 'no-store');
        const body = (req.body ?? {}) as Record<string, unknown>;
        const token = typeof body.token === 'string' ? body.token : '';
        // Another site's form cannot post a link here: a browser names the page that posted.
        const origin = req.get('origin');
        if (origin && origin !== new URL(config.baseUrl).origin) { fail('LOGIN_LINK_FAILED'); return; }
        try {
            // Checked again on open: the link was mailed with an address that passed when it was
            // asked for, and anything in a mailbox can be edited before it is clicked. A failed check
            // is not a refusal: the token is good, so the person is signed in and lands on the front
            // page. Checked after the redeem, which names the account: an app address must be one of
            // the account's own apps or one it holds a grant for (secaudit 2026-10, WEB-3).
            const result = await redeemLoginLink(storage, config, token);
            if (!result.ok) { fail(result.code); return; }
            const back = await loginReturnTarget(storage, config, body.redirect || undefined, result.ghii.ownerName);
            // The same test checkSecondFactor() makes (services/sign-in/password-check.ts): an account with
            // TOTP armed is asked for its code here as it is on the password sign-in. The link is
            // spent either way; the ticket carries the sign-in to the code (secaudit 2026-10-09, S1).
            if (twoStepArmed(result.ghii)) {
                await startLinkSecondFactor(storage, config, req, res, result.ghii, back);
                return;
            }
            // Required two-step sign-in (services/sign-in/sign-in-policy.ts): a link on a covered account
            // without TOTP opens no session; the front page's enrolment step takes over
            // (login-two-step.ts). The link is spent either way.
            if (twoStepCovers(config, await storage.getOwner(result.ghii.ownerName))) {
                await twoStepSetupRedirect(storage, config, res, result.ghii, back);
                return;
            }
            // A code key's first sign-in shows its new sign-in details first, then continues to `back`.
            const screen = await establishForGhii(storage, config, req, res, result.ghii, back);
            res.redirect(screen ?? back ?? `${config.baseUrl}/`);
        } catch (err) {
            const refused = signInRefusalOf(err);
            if (refused) { fail(refused.code); return; }
            logger.error('login link sign-in failed', { error: String(err) });
            fail('LOGIN_LINK_FAILED');
        }
    });

    // POST /v1/ghii/magic-link/second-factor: the code that finishes a link on a TOTP account.
    // Registered here, beside the route that starts it.
    registerLoginLinkSecondFactorRoute(router, config, storage);
}
