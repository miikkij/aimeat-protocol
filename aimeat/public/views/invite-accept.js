/**
 * @file invite-accept.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Public accept page for an EMAIL invitation. Reached via the emailed link
 *   /v1/invite?token=<token>. Loads the invitation (GET /v1/invitations/:token) and shows what the
 *   recipient is being invited to (organism + workspace roles + inviter). A NOT-yet-registered
 *   visitor registers right here (username + password; the invited email is shown, locked, and
 *   kept unverified until its code comes back) and is joined in one atomic POST /v1/invitations/:token/accept. An already
 *   registered / already logged-in visitor (including anyone returning from a social sign-in) accepts
 *   as their current account — BUT only when that account's verified email matches the invited
 *   address (recipient binding; the server enforces it and the page warns up front using the GET
 *   `viewer` verdict, so a wrong signed-in session cannot silently absorb the grant). Social sign-up +
 *   existing-user login reuse AIMEAT.auth.showLoginModal. On accept the server sets the refresh cookie
 *   and returns a redirect target (the inviter's allowlisted app return URL, else the profile); a full
 *   navigation there boots the SPA / opens the app logged-in.
 * @structure default export InviteAccept() — load invitation (+viewer) → register-and-join OR
 *   accept-as-me (email-matched) OR wrong-account panel (sign out / switch account).
 * @usage routed at /v1/invite?token=<token> by spa.html
 * @version-history
 *   v1.8.0 — 2026-12-22 — Over a limit of the code way (RATE_LIMITED) the page says which one, keeps the
 *     code field for the newest code, and offers the password form. A blocked person reads that the
 *     invitation is kept (BANNED). Security review portion 37.
 *   v1.7.0 — 2026-12-14 — The node's sign-in providers ("Continue with Microsoft") stand under the
 *     invitation's summary and above the fields, with "or" under them (AskPageFirst). Under "or" at the
 *     foot, the provider an organisation node uses was the last thing on the page.
 *   v1.0.0 — 2026-07-04 — Initial (email invitations for unregistered users).
 *   v1.0.1 — 2026-07-04 — React to the auth 'logout' event too, so an in-page logout flips back to
 *     the register form instead of leaving the stale accept-as-me button.
 *   v1.1.0 — 2026-07-10 — Social sign-in providers (GET /v1/auth/providers) rendered as co-equal
 *     "Continue with X" buttons: Google was hidden behind a text link, so invited first-timers
 *     concluded a password was mandatory.
 *   v1.2.0 — 2026-07-18 — SECURITY (invite-hijack): a signed-in visitor whose verified email does NOT
 *     match the invited address sees a "wrong account" panel (sign out / switch account) instead of an
 *     accept button; the server's 403 EMAIL_MISMATCH is rendered the same way as a fallback. Re-fetch
 *     the `viewer` verdict on login/logout. Redirect follows the accept response's return target.
 *   v1.3.0 — 2026-09-27 — Drawn from library components and writing no class (page group G9): the
 *     card is AskPage (the tag, the question, the ways to answer, and the other ways in under "or"),
 *     the invitation's summary the dim Box named by the organism, the fields TextFields in Fields,
 *     a refusal the error message, the answers Loud and Action. css/views/invite-accept.css is gone.
 *   v1.3.1 — 2026-09-28 — No escHtml() on text: preact escapes every text child and attribute itself,
 *     so the page showed `&quot;` and `&amp;` in the organism's name, description, workspace names and
 *     the invitation message (reported from a live invitation on an organisation node).
 *   v1.4.0 — 2026-10-01 — An APP invitation (kind 'app'): the box names the app and the role, and
 *     "no free place" (status app_waiting) is shown on the page instead of leaving it.
 *   v1.4.1 — 2026-10-05 — Comments only: the account made here keeps the invited address unverified
 *     until its code comes back (secaudit 2026-10, APP-2).
 *   v1.6.0 — 2026-12-02 — No password: the name, then a code mailed to the invited address (the accept's
 *     `request_code`), which signs in and proves the address (decision-an-emailed-invitation-is-accepted-
 *     with-a-code-to-the-invited). The password form only where the node sends no mail. Who invited and as
 *     what is one sentence in the reader's language, not "as admin" (Solo walk 2026-12-02, B8).
 *   v1.5.0 — 2026-11-12 — After a new account, the page asks for the address code the accept mailed
 *     (POST /v1/ghii/email/confirm with the new session), with "send a new code" and "confirm later".
 *     It went straight on before, so most invited people never typed the code, and a forgotten
 *     password later found no proven address to send a reset code to (reported from an organisation
 *     node on 4.3.0).
 *   v1.7.0 — 2026-12-17 — An invitation that names how its person signs in (federation phase D.1) offers
 *     only that way: their own AIMEAT (one press to the sign-in there, which comes back here signed in),
 *     Google, or a username and a password. The days an outsider stays are said in the box. A home
 *     invitation is not refused for the invited address, as the server does not bind it to one. A Google
 *     invitation on a node that has since stopped offering Google sign-in shows the ordinary ways, never a
 *     dead end (the server answers no way for it); a new one is refused when it is made.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { api } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { showLoginModal, logout } from '/js/services/auth.js';
import { useSession } from '/js/use-session.js';
import { AskPage, AskPageFirst } from '/components/AskPage.js';
import { Action, Loud } from '/components/Action.js';
import { Box } from '/components/Box.js';
import { Fields } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Label, Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Stack } from '/components/Layout.js';

const html = htm.bind(h);
const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
const fill = (s, vars) => Object.keys(vars).reduce((acc, k) => acc.split(`{${k}}`).join(vars[k]), s);

/**
 * Who invited, and as what, in one sentence of the reader's language. The role's own word ("admin")
 * read as a technical term in English inside a Finnish sentence (Solo walk 2026-12-02, B8): an
 * administrator or a member is said in words, any other role is left out.
 */
function invitedLine(who, role) {
  if (role === 'admin') return fill(tr('invite.invitedAsAdmin', '{who} invited you as an administrator.'), { who });
  if (role === 'member') return fill(tr('invite.invitedAsMember', '{who} invited you as a member.'), { who });
  return fill(tr('invite.invitedPlain', '{who} invited you.'), { who });
}

/** A limit of the code way, which leaves the password way open; the route's own request limit closes both. */
const isCodeLimit = (e) => e?.code === 'RATE_LIMITED' && e.response?.error?.details?.limit === 'invite_code';

export default function InviteAccept() {
  const token = new URLSearchParams(window.location.search).get('token') || '';
  const [state, setState] = useState({ status: 'loading', inv: null, viewer: null, error: '' });
  // Reactive to an in-place login/logout (the shared modal, or a sign-out on this page) so the view
  // flips between accept-as-me and the register form, and the effect below re-fetches the server's
  // per-session `viewer` verdict for the newly-active (or cleared) session.
  const session = useSession();
  const authed = !!session;
  const [form, setForm] = useState({ username: '', password: '', display_name: '' });
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [mismatch, setMismatch] = useState(false); // server said EMAIL_MISMATCH on POST (fallback path)
  const [providers, setProviders] = useState([]);
  // The address code step after a new account: { verificationId, token, after }. `after` is where the
  // page goes once the code is confirmed or put off: { url } or { waiting } (an app with no free place).
  const [confirmStep, setConfirmStep] = useState(null);
  const [code, setCode] = useState('');
  const [confirmNote, setConfirmNote] = useState('');
  // The code that accepts as a new account went to the invited address; or the node sends no mail.
  const [codeSent, setCodeSent] = useState(false);
  const [noMail, setNoMail] = useState(false);
  // A limit of the code way holds: the password form is offered, and shown once it is chosen.
  const [codeLimited, setCodeLimited] = useState(false);
  const [passwordChosen, setPasswordChosen] = useState(false);
  const byPassword = noMail || passwordChosen;

  // Social sign-in providers, rendered as co-equal buttons — an invited first-timer should not
  // conclude a password is mandatory when the node offers Google & co.
  useEffect(() => {
    let live = true;
    api('/v1/auth/providers')
      .then((res) => { if (live) setProviders(res?.data?.providers || []); })
      .catch(err => { swallowed('invite-accept: InviteAccept', err); });
    return () => { live = false; };
  }, []);

  // Full-page navigation to the provider's OIDC start; the callback redirects back here logged-in
  // (or with the one-time username-choice step), after which "Accept & join" joins as that account.
  function socialSignIn(p) {
    const back = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.href = (p.loginUrl || `/v1/ghii/login/${p.id}`) + '?redirect=' + back;
  }

  // A session change clears the stale EMAIL_MISMATCH verdict — it belonged to the previous account.
  useEffect(() => { setMismatch(false); }, [session]);

  // Load the invitation details (public). Re-runs when the session changes so `viewer.email_matches`
  // (whether accepting as the current account is allowed) reflects who is actually signed in.
  useEffect(() => {
    if (!token) { setState({ status: 'error', inv: null, viewer: null, error: tr('invite.missing', 'This invitation link is incomplete. Open the whole link from your invitation.') }); return undefined; }
    let live = true;
    api('/v1/invitations/' + encodeURIComponent(token))
      .then((res) => { if (live) setState({ status: 'ready', inv: res.data.invitation, viewer: res.data.viewer || null, error: '' }); })
      .catch((e) => { if (live) setState({ status: 'error', inv: null, viewer: null, error: e.message || tr('invite.invalid', 'This invitation is invalid, was cancelled, or has expired.') }); });
    return () => { live = false; };
  }, [token, authed]);

  // POST accept: with a body (new account) or empty (accept as the current session). On success the
  // server set the refresh cookie + returned a redirect target — a full navigation opens it logged-in.
  const accept = useCallback(async (body) => {
    setSubmitting(true); setFormError(''); setMismatch(false);
    try {
      const res = await api('/v1/invitations/' + encodeURIComponent(token) + '/accept', {
        method: 'POST', body: JSON.stringify(body || {}),
      });
      const data = (res && res.data) || {};
      // An app with no free place: the account exists and is signed in, the invitation stays open.
      // Say so here, where Accept can be pressed again later, instead of leaving for the app.
      // Otherwise the fallback mirrors the server default: land INSIDE the organism, flagged as a fresh join.
      const orgId = data.organism_id;
      const after = data.status === 'app_waiting'
        ? { waiting: tr('invite.appWaiting', data.reason || 'The app has no free place for a member right now. Open the invitation again later.') }
        : { url: data.redirect || (orgId ? `/v1/profile?tab=organisms&org=${encodeURIComponent(orgId)}&joined=1` : '/v1/profile#organisms') };
      // A new account was mailed the code that confirms its address: ask for it now. A person who
      // left without it could not reset a forgotten password later.
      const step = data.email_verification;
      if (data.created_account && data.token && step && step.sent && step.verification_id) {
        setConfirmStep({ verificationId: step.verification_id, token: data.token, after });
        setSubmitting(false);
        return;
      }
      leave(after);
    } catch (e) {
      if (e && e.code === 'EMAIL_MISMATCH') { setMismatch(true); setSubmitting(false); return; }
      // A refused code, in the reader's language (the accept with `code`).
      const codeWords = e && e.code === 'INVALID_CODE' ? tr('invite.confirmFailed', 'The code is wrong. Check it and try again.')
        : e && ['CODE_EXPIRED', 'TOO_MANY_ATTEMPTS'].includes(e.code) ? tr('invite.confirmExpired', 'This code no longer works. Send a new code.')
          : isCodeLimit(e) ? tr('invite.codeGuessLimit', 'This invitation has had too many wrong codes. Choose a password instead, or try a code again tomorrow.')
            : e && e.code === 'BANNED' ? tr('invite.blocked', 'You are blocked from this shared place, so the invitation does not open. It is kept: it opens when an admin of the place lifts the block.')
              : e && e.code === 'CAPACITY_FULL' ? tr('invite.full', 'This shared place is full, so the invitation does not open yet. It is kept: open it again when an owner or an admin of the place has raised the member limit.')
                : '';
      if (isCodeLimit(e)) setCodeLimited(true);
      setFormError(codeWords || e.message || tr('invite.acceptFailed', 'Could not accept the invitation.'));
      setSubmitting(false);
    }
  }, [token]);

  // Where the page goes after the accept (and after the code step): the app-waiting message on this
  // page, or a full navigation that boots the SPA or the app signed in.
  function leave(after) {
    if (after.waiting) {
      setConfirmStep(null);
      setFormError(after.waiting);
      setSubmitting(false);
      return;
    }
    window.location.href = after.url;
  }

  // The new account's own session, from the accept answer: the page has no SPA session yet.
  const confirmHeaders = () => ({ Authorization: 'Bearer ' + confirmStep.token });

  async function confirmCode() {
    const typed = code.trim();
    if (!typed) { setFormError(tr('invite.confirmCodeRequired', 'Type the code from the email.')); return; }
    setSubmitting(true); setFormError(''); setConfirmNote('');
    try {
      await api('/v1/ghii/email/confirm', {
        method: 'POST', headers: confirmHeaders(),
        body: JSON.stringify({ verification_id: confirmStep.verificationId, code: typed }),
      });
      leave(confirmStep.after);
    } catch (e) {
      const ended = e && ['EXPIRED', 'NOT_FOUND', 'TOO_MANY_ATTEMPTS'].includes(e.code);
      setFormError(e && e.code === 'INVALID_CODE' ? tr('invite.confirmFailed', 'The code is wrong. Check it and try again.')
        : ended ? tr('invite.confirmExpired', 'This code no longer works. Send a new code.')
          : (e && e.message) || tr('invite.confirmFailed', 'The code is wrong. Check it and try again.'));
      setSubmitting(false);
    }
  }

  async function resendCode() {
    setSubmitting(true); setFormError(''); setConfirmNote('');
    try {
      const res = await api('/v1/ghii/email/verify', {
        method: 'POST', headers: confirmHeaders(), body: JSON.stringify({ email: state.inv.email }),
      });
      setConfirmStep((s) => ({ ...s, verificationId: res.data.verification_id }));
      setCode('');
      setConfirmNote(tr('invite.confirmResent', 'We sent a new code.'));
    } catch (e) {
      setFormError((e && e.message) || tr('invite.acceptFailed', 'Could not accept the invitation.'));
    }
    setSubmitting(false);
  }

  function acceptAsNew() {
    const username = form.username.trim();
    const password = form.password;
    if (!username) { setFormError(tr('invite.usernameRequired', 'Choose a username.')); return; }
    if (!password) { setFormError(tr('invite.passwordRequired', 'Choose a password.')); return; }
    accept({ username, password, display_name: form.display_name.trim() || undefined });
  }

  // NO PASSWORD (Jouni, 2026-12-02, decision-an-emailed-invitation-is-accepted-with-a-code-to-the-invited):
  // the name, then a code mailed to the invited address, which signs the person in and proves the address.
  // The password form is only for a node that sends no mail (`sent: false`).
  async function requestCode() {
    if (!form.username.trim()) { setFormError(tr('invite.usernameRequired', 'Choose a username.')); return; }
    setSubmitting(true); setFormError(''); setConfirmNote('');
    try {
      const res = await api('/v1/invitations/' + encodeURIComponent(token) + '/accept', {
        method: 'POST', body: JSON.stringify({ request_code: true, locale: document.documentElement.lang || undefined }),
      });
      if (res?.data?.sent) {
        if (codeSent) setConfirmNote(tr('invite.confirmResent', 'We sent a new code.'));
        setCodeSent(true);
        setCode('');
      } else {
        setNoMail(true);
      }
    } catch (e) {
      if (isCodeLimit(e)) {
        // The newest code may still be good, also when it was asked before this page was loaded.
        setCodeSent(true); setCodeLimited(true);
        setFormError(tr('invite.codeSendLimit', 'Several codes were sent to this address already, so we sent no new one. Use the newest one, or choose a password.'));
      } else if (e && e.code === 'BANNED') {
        setFormError(tr('invite.blocked', 'You are blocked from this shared place, so the invitation does not open. It is kept: it opens when an admin of the place lifts the block.'));
      } else if (e && e.code === 'CAPACITY_FULL') {
        setFormError(tr('invite.full', 'This shared place is full, so the invitation does not open yet. It is kept: open it again when an owner or an admin of the place has raised the member limit.'));
      } else setFormError((e && e.message) || tr('invite.acceptFailed', 'Could not accept the invitation.'));
    }
    setSubmitting(false);
  }

  function acceptWithCode() {
    const typed = code.trim();
    if (!typed) { setFormError(tr('invite.confirmCodeRequired', 'Type the code from the email.')); return; }
    accept({ username: form.username.trim(), code: typed, display_name: form.display_name.trim() || undefined });
  }

  function signInInstead() {
    showLoginModal({});
  }

  // Sign out and stay on the accept page, so the visitor can register the invited email or sign in as
  // the account it belongs to. The session hook flips `authed` and re-fetches the viewer verdict.
  function signOutAndRetry() {
    logout().catch(err => { swallowed('invite-accept: signOutAndRetry', err); });
  }

  if (state.status === 'loading') {
    return html`<${AskPage} message=${tr('common.loading', 'Loading…')} />`;
  }
  if (state.status === 'error') {
    return html`
      <${AskPage} title=${tr('invite.errorTitle', 'Invitation unavailable')}
        doors=${html`<${Action} href="/v1/profile">${tr('common.back', 'Back')}<//>`}>
        <${Note} kind="lead">${state.error}<//>
      <//>`;
  }

  const inv = state.inv;
  const viewer = state.viewer;
  const org = inv.organism || {};
  const app = inv.kind === 'app' && inv.app ? inv.app : null;
  const workspaces = inv.workspaces || [];
  const tag = html`<${Mark} tone="coral">${tr('invite.badge', 'Invitation')}<//>`;
  // What the invitation is to, by whom and as what, in the dim box: the organism, or the app, by name.
  const summary = html`
    <${Box} tone="dim" name=${app ? app.name : (org.name || '')}>
      ${!app && org.description ? html`<${Note}>${org.description}<//>` : null}
      <${Note} kind="lead">${invitedLine(inv.invited_by || '', app ? app.role : (inv.org_role || 'member'))}<//>
      ${workspaces.length ? html`
        <${Label} block>${tr('invite.workspacesLabel', "You'll get access to:")}<//>
        <${Stack} list gap="tight">
          ${workspaces.map((w) => html`<span key=${w.ws}>${w.name || w.ws} — ${w.role}</span>`)}
        <//>` : null}
      ${inv.message ? html`<${Note} kind="quiet">“${inv.message}”<//>` : null}
      ${inv.external_days ? html`<${Note} kind="quiet">${fill(tr('invite.daysBody', 'You join for {days} days and see only what you were invited to.'), { days: String(inv.external_days) })}<//>` : null}
    <//>`;

  // The account was just made here: confirm the invited address with the code mailed to it. Asked
  // before anything else, because the session the accept set may already flip `authed`.
  if (confirmStep) {
    return html`
      <${AskPage} tag=${tag} title=${tr('invite.confirmTitle', 'Confirm your email address')}
        doors=${html`
          <${Loud} onClick=${confirmCode} disabled=${submitting}>
            ${submitting ? tr('invite.confirming', 'Confirming…') : tr('invite.confirmCta', 'Confirm')}
          <//>`}
        or=${tr('invite.or', 'OR')}
        ways=${html`
          <${Action} onClick=${resendCode} disabled=${submitting}>${tr('invite.confirmResend', 'Send a new code')}<//>
          <${Action} onClick=${() => leave(confirmStep.after)} disabled=${submitting}>${tr('invite.confirmLater', 'Confirm later')}<//>`}>
        <${Note} kind="lead">${fill(tr('invite.confirmBody', 'We sent a six-digit code to {email}. Type it here. With a confirmed address you can reset your password if you forget it.'), { email: inv.email || '' })}<//>
        <${Fields}>
          <${TextField} label=${tr('invite.confirmCodeLabel', 'Code')} autoFocus inputMode="numeric" autoComplete="one-time-code"
            maxLength=${6} value=${code} onInput=${(v) => setCode(v)} onEnter=${confirmCode} />
        <//>
        ${confirmNote ? html`<${Note} kind="message">${confirmNote}<//>` : null}
        ${formError ? html`<${Note} kind="message" error>${formError}<//>` : null}
        <${Note} kind="quiet">${tr('invite.confirmLaterNote', 'You can also confirm the address later in Profile → Email.')}<//>
      <//>`;
  }

  // Signed in, but this account is NOT the invited party (verified email doesn't match) — OR the
  // server refused a POST with EMAIL_MISMATCH. Never let a wrong account absorb an operator-curated
  // invitation: explain, and offer to sign out / switch account rather than showing an accept button.
  // A home invitation is bound to the person's home address, not to the invited email (the server's own rule).
  // The server answers no way for a Google invitation on a node that no longer offers Google sign-in
  // (routes/invite-accept.ts inviteWay), so such a page shows the ordinary ways.
  const way = inv.sign_in || null;
  const wrongAccount = authed && (mismatch || (way !== 'home' && viewer && viewer.email_matches === false));
  if (wrongAccount) {
    const who = (viewer && viewer.owner) || session?.owner || '';
    return html`
      <${AskPage} tag=${tag} title=${tr('invite.mismatchTitle', 'Wrong account')}
        doors=${html`
          <${Action} onClick=${signInInstead}>${tr('invite.switchAccount', 'Use a different account')}<//>
          <${Loud} onClick=${signOutAndRetry}>${tr('invite.signOutRetry', 'Sign out')}<//>`}>
        ${summary}
        <${Note} kind="message" error>
          ${who ? fill(tr('invite.signedInAs', "You're signed in as {owner}."), { owner: who }) + ' ' : null}
          ${fill(tr('invite.mismatchBody', 'This invitation was sent to {email}. It can only be accepted by the account whose verified email is that address. Sign out and open the link again, or ask the inviter to add your account directly.'), { email: inv.email || '' })}
        <//>
      <//>`;
  }

  // Already signed in as the invited party (verified email matches): accept as the current account.
  if (authed) {
    return html`
      <${AskPage} tag=${tag} title=${tr('invite.acceptTitle', "You're invited")}
        doors=${html`
          <${Loud} onClick=${() => accept({})} disabled=${submitting}>
            ${submitting ? tr('invite.joining', 'Joining…') : tr('invite.acceptCta', 'Accept & join')}
          <//>`}>
        ${summary}
        ${formError ? html`<${Note} kind="message" error>${formError}<//>` : null}
      <//>`;
  }

  // Not signed in, and the invitation names the way (federation phase D.1): only that way is offered.
  // Their own AIMEAT: one press to the sign-in there (GET /v1/ghii/login/federated/start), which comes
  // back to this page signed in, where "Accept & join" is the page above.
  if (way === 'home' && inv.home) {
    // A node id holds no '@', so the home node is what follows the last one in the home address.
    const node = inv.home.slice(inv.home.lastIndexOf('@') + 1);
    const back = encodeURIComponent(window.location.pathname + window.location.search);
    return html`
      <${AskPage} tag=${tag} title=${tr('invite.acceptTitle', "You're invited")}
        doors=${html`<${Loud} href=${'/v1/ghii/login/federated/start?home=' + encodeURIComponent(node) + '&back=' + back}>${fill(tr('invite.homeCta', 'Sign in on {node}'), { node })}<//>`}>
        ${summary}
        <${Note} kind="lead">${fill(tr('invite.homeBody', 'Accept with your own AIMEAT account, {ghii}. You sign in on your own AIMEAT, {node}, and your password stays there.'), { ghii: inv.home, node })}<//>
        ${formError ? html`<${Note} kind="message" error>${formError}<//>` : null}
      <//>`;
  }
  // Google: the Google button alone.
  if (way === 'google') {
    const google = providers.find((p) => p.id === 'google');
    if (!google) return html`<${AskPage} message=${tr('common.loading', 'Loading…')} />`;
    return html`
      <${AskPage} tag=${tag} title=${tr('invite.acceptTitle', "You're invited")}
        doors=${html`<${Loud} onClick=${() => socialSignIn(google)}>${fill(tr('invite.continueWith', 'Continue with {label}'), { label: google.label || 'Google' })}<//>`}>
        ${summary}
        <${Note} kind="lead">${tr('invite.googleBody', 'Accept by signing in with Google. The person who invited you chose this way.')}<//>
      <//>`;
  }
  // A password: a username and a password for a new account, or a sign-in with an account that has one.
  if (way === 'password') {
    return html`
      <${AskPage} tag=${tag} title=${tr('invite.acceptTitle', "You're invited")}
        doors=${html`<${Loud} onClick=${acceptAsNew} disabled=${submitting}>${submitting ? tr('invite.creating', 'Creating account…') : tr('invite.registerCta', 'Create account & join')}<//>`}
        or=${tr('invite.or', 'OR')}
        ways=${html`<${Action} onClick=${signInInstead}>${tr('invite.signInInstead', 'Already have an account? Sign in')}<//>`}>
        ${summary}
        <${Note} kind="lead">${tr('invite.passwordBody', 'Choose a username and a password. You sign in here with them.')}<//>
        <${Fields}>
          <${TextField} label=${tr('invite.emailLabel', 'Your email')} type="email" value=${inv.email || ''} readOnly />
          <${TextField} label=${tr('invite.usernameLabel', 'Choose a username')} autoFocus value=${form.username}
            onInput=${(v) => setForm((f) => ({ ...f, username: v }))} placeholder=${tr('invite.usernamePlaceholder', 'e.g. alice')} />
          <${TextField} label=${tr('invite.displayNameLabel', 'Display name (optional)')} value=${form.display_name}
            onInput=${(v) => setForm((f) => ({ ...f, display_name: v }))} />
          <${TextField} label=${tr('invite.passwordLabel', 'Choose a password')} type="password" value=${form.password}
            onInput=${(v) => setForm((f) => ({ ...f, password: v }))} placeholder=${tr('invite.passwordPlaceholder', 'At least 8 characters')} />
        <//>
        ${formError ? html`<${Note} kind="message" error>${formError}<//>` : null}
      <//>`;
  }

  // Not signed in: a name, then the code mailed to the invited address, which signs in and proves the
  // address. A node that sends no mail keeps the password form (`noMail`).
  const typeCode = codeSent && !byPassword;
  const door = byPassword
    ? html`<${Loud} onClick=${acceptAsNew} disabled=${submitting}>
        ${submitting ? tr('invite.creating', 'Creating account…') : tr('invite.registerCta', 'Create account & join')}
      <//>`
    : codeSent
      ? html`<${Loud} onClick=${acceptWithCode} disabled=${submitting}>
          ${submitting ? tr('invite.creating', 'Creating account…') : tr('invite.codeAcceptCta', 'Join')}
        <//>`
      : html`<${Loud} onClick=${requestCode} disabled=${submitting}>
          ${submitting ? tr('invite.codeSending', 'Sending…') : tr('invite.codeSendCta', 'Email me a code')}
        <//>`;
  return html`
    <${AskPage} tag=${tag} title=${tr('invite.acceptTitle', "You're invited")}
      doors=${door}
      or=${tr('invite.or', 'OR')}
      ways=${html`
        ${codeLimited && !byPassword ? html`<${Action} onClick=${() => { setPasswordChosen(true); setFormError(''); }} disabled=${submitting}>${tr('invite.passwordInstead', 'Choose a password instead')}<//>` : null}
        ${typeCode && !codeLimited ? html`<${Action} onClick=${requestCode} disabled=${submitting}>${tr('invite.confirmResend', 'Send a new code')}<//>` : null}
        <${Action} onClick=${signInInstead}>
          ${tr('invite.signInInstead', 'Already have an account? Sign in')}
        <//>`}>
      ${summary}
      ${providers.length ? html`
        <${AskPageFirst} or=${tr('invite.or', 'OR')}>
          ${providers.map((p) => html`
            <${Action} key=${p.id} onClick=${() => socialSignIn(p)}>
              ${fill(tr('invite.continueWith', 'Continue with {label}'), { label: p.label || p.id })}
            <//>`)}
        <//>` : null}
      <${Fields}>
        <${TextField} label=${tr('invite.emailLabel', 'Your email')} type="email" value=${inv.email || ''} readOnly />
        <${TextField} label=${tr('invite.usernameLabel', 'Choose a username')} autoFocus=${!codeSent} value=${form.username}
          onInput=${(v) => setForm((f) => ({ ...f, username: v }))} placeholder=${tr('invite.usernamePlaceholder', 'e.g. alice')} />
        <${TextField} label=${tr('invite.displayNameLabel', 'Display name (optional)')} value=${form.display_name}
          onInput=${(v) => setForm((f) => ({ ...f, display_name: v }))} />
        ${byPassword ? html`
          <${TextField} label=${tr('invite.passwordLabel', 'Choose a password')} type="password" value=${form.password}
            onInput=${(v) => setForm((f) => ({ ...f, password: v }))} placeholder=${tr('invite.passwordPlaceholder', 'At least 8 characters')} />` : null}
        ${typeCode ? html`
          <${TextField} label=${tr('invite.confirmCodeLabel', 'Code')} autoFocus inputMode="numeric" autoComplete="one-time-code"
            maxLength=${6} value=${code} onInput=${(v) => setCode(v)} onEnter=${acceptWithCode} />` : null}
      <//>
      ${!codeSent && !byPassword ? html`<${Note} kind="quiet">${tr('invite.codeHow', 'No password is needed. We email a six-digit code to the address above, and the code signs you in.')}<//>` : null}
      ${typeCode ? html`<${Note} kind="lead">${fill(tr('invite.codeSentBody', 'We sent a six-digit code to {email}. Type it here to join.'), { email: inv.email || '' })}<//>` : null}
      ${noMail ? html`<${Note} kind="quiet">${tr('invite.noMailBody', 'This AIMEAT sends no email, so choose a password instead.')}<//>` : null}
      ${confirmNote ? html`<${Note} kind="message">${confirmNote}<//>` : null}
      ${formError ? html`<${Note} kind="message" error>${formError}<//>` : null}
    <//>`;
}
