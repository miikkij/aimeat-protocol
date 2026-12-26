/**
 * @file views/profile/access-tab/connections.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Connected Accounts section (TARGET-057) — the accounts the owner holds at external
 *   services, and the one place they can all be seen and taken away.
 *
 *   IT LIVES HERE AND NOT IN AN APP because a person must be able to find everything they have
 *   given a third party in ONE place. An app-by-app panel means that revoking an account requires
 *   remembering which app created it, which is the same as not being able to revoke it.
 *
 *   `needs_reauth` is rendered as a BUTTON THAT FIXES IT, not as an error. It is the expected end of
 *   a token's life, it happens to every long-lived connection eventually, and showing it in red
 *   turns a two-click repair into a support question.
 * @structure ConnectionsSection — GET /v1/connections + /providers + /clients, connect via a
 *   pop-up, revoke · OwnApp — one service's own-app credentials.
 * @version-history
 *   v1.15.1 — 2026-12-26 — The provider's window gets no handle on this page (js/connect-window.js), and a
 *     window the browser blocked is said as that, as the Email page says it (security review portion 82).
 *   v1.15.0 — 2026-12-25 — With connections switched off on the server, the stored accounts are listed
 *     with Disconnect, the calendars among them, and nothing offers a new connection. The posts that
 *     wait for the person's answer stand first (waiting-posts.js). (Security review, decisions of
 *     portions 53 and 54.)
 *   v1.14.0 — 2026-12-25 — An account an outside app connected is named as the app's, no longer as an
 *     agent's (security review portion 54).
 *   v1.13.0 — 2026-12-05 — The calendars (Google and Microsoft, reading and adding events as separate
 *     permissions, and what was written) are the block calendars.js above the other accounts, which
 *     get a heading of their own; the four calendar providers leave the lists below. `isOperator`
 *     passes to that block. OwnApp is built by one function for both.
 *   v1.12.0 — 2026-11-28 — Google Calendar (google-calendar) carries a note: it reads the main calendar
 *     and changes nothing.
 *   v1.11.0 — 2026-11-27 — A provider's name is said in the reader's language where it has words in it
 *     (providerLabel: "Liitä SharePoint and OneDrive" was English on a Finnish page), and a connected
 *     account's line names its provider instead of the provider's id.
 *   v1.10.0 — 2026-11-27 — A connect round is waited on with js/connection-wait.js, shared with the Email page:
 *     the node's `connections` live domain instead of a poll every 1.2 s, and a renewed sign-in (the same row
 *     made active again) counts as finished; the row count did not move for it.
 *   v1.9.0 — 2026-11-02 — SharePoint and OneDrive (microsoft-files, microsoft-files-write) carry a note
 *     each: an administrator may have to approve the app, and writing is a permission of its own.
 *   v1.8.0 — 2026-10-09 — "Accounts your agents connected": the owner sees each account an agent
 *     connected, named by its agent, and disconnects it (GET and DELETE /v1/connections/agents;
 *     secrets audit 2026-10-09, F2).
 *   v1.7.2 — 2026-09-28 — No escHtml() on text preact renders: preact escapes text and attributes
 *     itself, so names with a quote or an ampersand showed as &quot; / &amp;.
 *   v1.7.1 — 2026-09-26 — An account's name turns coral under the pointer again, as main's
 *     .mem-item:hover drew it (Row hover; fix pass).
 *   v1.7.0 — 2026-09-26 — Every part is a component that takes data, and the file writes no class
 *     (component plan, page group G3): the accounts are a List (its empty line the List's), a
 *     service's fields TextFields beside its Connect action, each service after the first under a
 *     hairline (Split), "use your own app" indented behind its line (Split side), the help lines
 *     Notes. `inRow` leaves out the heading and intro where the page's section says them (Access
 *     03; the .ac-kept rule hid them until now).
 *   v1.6.0 — 2026-09-26 — A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v1.5.0 — 2026-09-25 — The older tabs' remaining help lines are the Hint (.poster-hint); their own sizes and greys go, a place keeps its margin (a unification: the look most tabs use).
 *   v1.4.0 — 2026-09-25 — The connected accounts are the Listing (css/components/listing.css), a unification: the look most tabs use. The empty line stands on its own after the heading.
 *   v1.3.0 — 2026-09-25 — Every one-line field is the Text field (.og-input); a place keeps only its layout (a unification: the look most tabs use).
 *   v1.2.0 — 2026-09-25 — A delete, revoke or reset link keeps its coral as the action link's danger
 *     tone, .poster-action--danger (Jouni's decision "Action link").
 *   v1.1.0 — 2026-09-25 — Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   2026-10-15 -- Facebook, Instagram and Reddit get their before-you-connect notes, and Facebook a
 *     page-name field that becomes the start's `account` (which page, when the person manages several).
 *   2026-09-25 -- The lines that say a list is empty (or has nothing to show yet) are the quiet sentence (.poster-quiet, QuietNote), a unification: Jouni's decision "Empty line".
 *   v1.0.0 — 2026-08-02 — Initial (TARGET-057 phase 3).
 *   v1.1.0 — 2026-08-02 — Bring your own app, per service. Closed by default: it is the
 *     advanced door, and a pair of secret fields in front of everybody teaches the wrong habit.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, tOr } from '/js/i18n.js';
import { useConfirm } from '/components/Modal.js';
import { List, Row, Name, Doors } from '/components/List.js';
import { Action, Actions } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { SubHeading } from '/components/SubHeading.js';
import { TextField } from '/components/TextField.js';
import { Row as Line, Stack, Split, Space } from '/components/Layout.js';
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { waitForConnection, snapshot } from '/js/connection-wait.js';
import { openConnectWindow } from '/js/connect-window.js';
import { CalendarsBlock, isCalendarProvider } from './calendars.js';
import { WaitingPosts } from './waiting-posts.js';

/** Things a user must be told BEFORE they try, because the failure they prevent is unreadable. */
const NOTES = {
  mastodon: ['cxNoteMastodonNeeds', 'cxNoteMastodonBefore'],
  youtube: ['cxNoteYoutubeBefore'],
  bluesky: ['cxNoteBlueskyNeeds', 'cxNoteBlueskyWhere', 'cxNoteBlueskyBefore'],
  linkedin: ['cxNoteLinkedinBefore'],
  x: ['cxNoteXBefore'],
  facebook: ['cxNoteFacebookBefore'],
  instagram: ['cxNoteInstagramBefore'],
  reddit: ['cxNoteRedditBefore'],
  'microsoft-files': ['cxNoteFilesBefore'],
  'microsoft-files-write': ['cxNoteFilesWriteBefore'],
};

/** Providers whose one sign-in reaches several accounts, so the person names the one they mean. */
const NAMES_AN_ACCOUNT = new Set(['facebook']);

/**
 * A provider's name in the reader's language. The node's label is English ("SharePoint and OneDrive
 * (writing)", "Gmail (sending)") and stays the same for an API caller; a locale key
 * `profile.access.cxProvider.<id>` (a hyphen in the id written as _) says it here when there is one,
 * and a brand name needs none.
 */
const providerLabel = (id, fallback) => tOr(`profile.access.cxProvider.${String(id ?? '').replace(/-/g, '_')}`, fallback ?? id ?? '');

/** An account an outside (ecosystem) app connected: its identity starts with `eco:`, an agent's never does. */
const isOutsideApp = (conn) => String(conn?.principal ?? '').startsWith('eco:');

/**
 * @param {{ showToast: Function, inRow?: boolean, isOperator?: boolean }} props `inRow`: the section stands
 *   inside a page section that already says its heading and intro (Access, 03), so it leaves out its
 *   own. `isOperator`: the person runs this service, so a calendar it has not set up names its settings.
 */
export function ConnectionsSection({ showToast, inRow, isOperator }) {
  const [connections, setConnections] = useState([]);
  /** The accounts the owner's agents connected, each naming its agent (GET /v1/connections/agents). */
  const [agentConnections, setAgentConnections] = useState([]);
  const [providers, setProviders] = useState([]);
  const [instances, setInstances] = useState({});
  // Supplied credentials, per provider per field. Held only until the POST; nothing here is
  // persisted client-side, and the server never sends any of it back.
  const [fields, setFields] = useState({});
  const [busy, setBusy] = useState('');
  /** The caller's OWN app registrations, keyed by provider. */
  const [ownClients, setOwnClients] = useState([]);
  /** Which provider's "use your own app" form is open. One at a time, closed by default. */
  const [ownOpen, setOwnOpen] = useState('');
  /** Typed id/secret, held only until the PUT. The secret is write-only and never comes back. */
  const [ownDraft, setOwnDraft] = useState({});
  const [unavailable, setUnavailable] = useState(false);
  /** The operator switched connections off: what is stored is listed, to be disconnected. */
  const [off, setOff] = useState(false);
  const { confirm, ConfirmUI } = useConfirm();

  const load = useCallback(async () => {
    try {
      const list = await apiGet('/v1/connections');
      // Switched off on this server: the list still answers, and nothing else is on offer.
      const isOff = list?.data?.connections_enabled === false;
      setOff(isOff);
      const [provs, mine] = isOff ? [null, null] : await Promise.all([
        apiGet('/v1/connections/providers'),
        apiGet('/v1/connections/clients'),
      ]);
      // apiGet returns the WHOLE envelope, so the payload is under .data. Reading it a level
      // too high yields undefined -> [], which renders as a believable empty state rather than an
      // error, and that is exactly how this stayed wrong through a typecheck and a lint.
      setConnections(list?.data?.connections || []);
      setProviders(provs?.data?.providers || []);
      setOwnClients(mine?.data?.clients || []);
      setUnavailable(false);
      // Read on its own: it answers only the owner in person, and a refusal there must not hide
      // the owner's own accounts above.
      try {
        const agents = await apiGet('/v1/connections/agents');
        setAgentConnections(agents?.data?.connections || []);
      } catch (err) {
        swallowed('connections-agents-load', err);
        setAgentConnections([]);
      }
    } catch (err) {
      // The list could not be read. Nothing beats an empty list that reads as "you have no accounts".
      swallowed('connections-load', err);
      setUnavailable(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  // Every tab showing server data re-reads on a live update.
  useEffect(() => {
    const handler = () => void load();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load]);

  /**
   * The round finishes WITHOUT anything touching the pop-up window, which gets no handle on this page
   * either (js/connect-window.js). js/connection-wait.js waits on the done page's BroadcastChannel and on the node's
   * `connections` live domain, and notices a renewed sign-in (the same row made active again) as
   * well as a new row; it polls nothing.
   */
  const listConnections = useCallback(async () => (await apiGet('/v1/connections'))?.data?.connections ?? [], []);

  /**
   * Consent happens at the provider, in a pop-up. Completion is detected by that window closing and
   * a re-read of the list, because a cross-origin child window cannot be asked what happened to it
   * — and treating "the window opened" as success would report a cancelled connection as connected.
   */
  const connect = useCallback(async (provider) => {
    setBusy(provider.id);
    try {
      const res = await apiPost('/v1/connections/start', {
        provider: provider.id,
        instance: provider.instanceScoped ? (instances[provider.id] || undefined) : undefined,
        // Which page, for a provider whose sign-in reaches several (Facebook). Same field, other meaning.
        account: NAMES_AN_ACCOUNT.has(provider.id) ? (instances[provider.id] || undefined) : undefined,
        mode: 'personal',
        return_url: '/connection-done.html',
      });
      const url = res?.data?.authorize_url;
      if (!url) throw new Error('no authorize url');
      const before = snapshot(await listConnections());
      const win = openConnectWindow(url);
      if (!win) {
        showToast(t('profile.access.cxPopupBlocked'));
        setBusy('');
        return;
      }
      await waitForConnection(before, listConnections);
      await load();
    } catch (err) {
      swallowed('connections-start', err);
      showToast(t('profile.access.cxConnectFailed') || 'Could not start connecting that account');
    }
    setBusy('');
  }, [instances, load, showToast, listConnections]);

  /**
   * The other way to connect: the user supplies a credential and there is no round trip to the
   * provider's consent screen. Kept separate from connect() because the two must never overlap —
   * attaching an OAuth provider would be a way to skip its consent screen, and the server refuses
   * that in both directions.
   */
  const attach = useCallback(async (provider) => {
    setBusy(provider.id);
    try {
      await apiPost('/v1/connections/attach', {
        provider: provider.id,
        mode: 'personal',
        fields: fields[provider.id] || {},
      });
      // Cleared on success so a secret does not sit in a form field after it has been stored.
      setFields(f => ({ ...f, [provider.id]: {} }));
      await load();
    } catch (err) {
      swallowed('connections-attach', err);
      // The server's reason is the useful half here: "that is your account password, not an app
      // password" is actionable in a way that "could not connect" is not.
      showToast(err?.message || t('profile.access.cxConnectFailed') || 'Could not connect that account');
    }
    setBusy('');
  }, [fields, load, showToast]);

  // useConfirm is (message, onConfirm, opts) — positional, with a callback. Passing it an options
  // object and awaiting the result renders an EMPTY dialog and never runs the action: the owner is
  // asked to confirm losing an account without being told which one, and pressing Confirm does
  // nothing. Both halves of that were live until the browser pass caught them.
  const revoke = useCallback((conn) => {
    const message = (t('profile.access.cxConfirm')
      || 'Disconnect {account}? Apps that publish to it will stop being able to.')
      .replace('{account}', conn.accountLabel);
    confirm(message, async () => {
      try {
        const res = await apiDelete('/v1/connections/' + encodeURIComponent(conn.id));
        // Honest about which half happened: a token still live at the provider is something the
        // owner may want to go and remove there themselves.
        showToast(res?.data?.told_provider
          ? (t('profile.access.cxRevokedTold') || 'Disconnected, and the service was told.')
          : (t('profile.access.cxRevokedLocal') || 'Disconnected here. The service could not be reached, so check it there too.'));
        await load();
      } catch (err) {
        swallowed('connections-revoke', err);
        showToast(t('profile.access.cxRevokeFailed') || 'Could not disconnect that account');
      }
    }, {
      title: t('profile.access.cxDisconnect') || 'Disconnect',
      confirmLabel: t('profile.access.cxDisconnect') || 'Disconnect',
      danger: true,
    });
  }, [confirm, load, showToast]);

  /**
   * Register the caller's own app at a provider.
   *
   * Deliberately does NOT move existing connections onto it. Each one can only be renewed by the
   * client that minted its token, so silently repointing them would break every account the person
   * already had, on its next renewal, hours later. The toast says so rather than leaving them to
   * discover it.
   */
  const saveOwnClient = useCallback(async (providerId) => {
    const draft = ownDraft[providerId] || {};
    if (!draft.clientId?.trim() || !draft.clientSecret?.trim()) {
      showToast(t('profile.access.cxOwnNeedsBoth') || 'Both the client ID and the secret are needed.');
      return;
    }
    setBusy(providerId);
    try {
      await apiPut('/v1/connections/clients', {
        provider: providerId,
        client_id: draft.clientId.trim(),
        client_secret: draft.clientSecret.trim(),
      });
      // Cleared immediately: there is no reason for a secret to stay in a form after it has been
      // sent, and the server will never send it back to repopulate the field anyway.
      setOwnDraft(prev => ({ ...prev, [providerId]: {} }));
      setOwnOpen('');
      showToast(t('profile.access.cxOwnSaved')
        || 'Saved. Accounts you connect from now on will use your app; the ones you already have keep theirs.');
      await load();
    } catch (err) {
      swallowed('connections-own-client', err);
      showToast(t('profile.access.cxOwnFailed') || 'Could not save those app credentials');
    }
    setBusy('');
  }, [ownDraft, load, showToast]);

  const removeOwnClient = useCallback((providerId, count) => {
    // Refused server-side while anything depends on it; asked here too, so the person is not
    // surprised by a refusal they could have seen coming.
    if (count > 0) {
      showToast((t('profile.access.cxOwnInUse')
        || 'Disconnect the {n} account(s) made with this app first.').replace('{n}', String(count)));
      return;
    }
    confirm(t('profile.access.cxOwnRemoveAsk') || 'Remove your own app for this service?', async () => {
      try {
        await apiDelete('/v1/connections/clients/' + encodeURIComponent(providerId));
        showToast(t('profile.access.cxOwnRemoved') || 'Removed. This service falls back to the app this server provides.');
        await load();
      } catch (err) {
        swallowed('connections-own-client-remove', err);
        showToast(t('profile.access.cxOwnFailed') || 'Could not remove those app credentials');
      }
    }, {
      title: t('profile.access.cxOwnRemove') || 'Remove app',
      confirmLabel: t('profile.access.cxOwnRemove') || 'Remove app',
      danger: true,
    });
  }, [confirm, load, showToast]);

  /** Take an account away from one of the owner's agents or outside apps: DELETE /v1/connections/agents/:id. */
  const revokeAgent = useCallback((conn) => {
    const message = (isOutsideApp(conn)
      ? t('profile.access.cxAppConfirm') || 'Disconnect {account} from the outside app {agent}? The app can no longer use it.'
      : t('profile.access.cxAgentConfirm') || 'Disconnect {account} from the agent {agent}? The agent can no longer use it.')
      .replace('{account}', conn.accountLabel).replace('{agent}', conn.agent);
    confirm(message, async () => {
      try {
        const res = await apiDelete('/v1/connections/agents/' + encodeURIComponent(conn.id));
        showToast(res?.data?.told_provider
          ? (t('profile.access.cxRevokedTold') || 'Disconnected, and the service was told.')
          : (t('profile.access.cxRevokedLocal') || 'Disconnected here. The service could not be reached, so check it there too.'));
        await load();
      } catch (err) {
        swallowed('connections-agent-revoke', err);
        showToast(t('profile.access.cxRevokeFailed') || 'Could not disconnect that account');
      }
    }, {
      title: t('profile.access.cxDisconnect') || 'Disconnect',
      confirmLabel: t('profile.access.cxDisconnect') || 'Disconnect',
      danger: true,
    });
  }, [confirm, load, showToast]);

  // The posts that wait for the person's answer come first; they have a read of their own.
  const waiting = html`<${WaitingPosts} showToast=${showToast}
    providerLabel=${(id) => providerLabel(id, providers.find(p => p.id === id)?.label)} />`;
  // Off and nothing stored: the page's own line says connections are off, and there is nothing to list.
  if (unavailable || (off && !connections.length && !agentConnections.length)) return waiting;

  /** "Use your own app" for one provider, for the service blocks below and the calendars block. */
  const ownAppFor = (p) => html`
    <${OwnApp}
      provider=${p}
      client=${ownClients.find(c => c.provider === p.id)}
      open=${ownOpen === p.id}
      busy=${busy === p.id}
      draft=${ownDraft[p.id] || {}}
      onToggle=${() => setOwnOpen(ownOpen === p.id ? '' : p.id)}
      onDraft=${(field, value) => setOwnDraft(prev => ({
        ...prev, [p.id]: { ...(prev[p.id] || {}), [field]: value },
      }))}
      onSave=${() => saveOwnClient(p.id)}
      onRemove=${(count) => removeOwnClient(p.id, count)} />`;
  // The calendars have a block of their own (calendars.js): each calendar's reading and writing as
  // two permissions, and what was written. They are left out of the lists below.
  const hasCalendars = providers.some(p => isCalendarProvider(p.id));

  /* One service per block, and the eye has to tell where one ends: from the second block on, a
     hairline and air above (Split). MEASURED before the line existed: the "use your own app" control
     sat 52-83px below the Connect button it belongs to and 16px above the NEXT service's, so
     proximity said it belonged to the wrong one in every single case. */
  const serviceBlock = (p, i, body) => (i
    ? html`<${Split} key=${p.id} above="large" pad="large" gap="small">${body}<//>`
    : html`<${Stack} key=${p.id} gap="small">${body}<//>`);

  return html`
    <${ConfirmUI} />
    ${inRow ? null : html`<${SubHeading} level=${3}>${t('profile.access.cxTitle') || 'Connected accounts'}<//>
      <${Note}>${t('profile.access.cxIntro')
        || 'Accounts you have connected at other services. The credential stays on this server — an app is only ever told which account it may use, never the account itself.'}<//>`}

    ${waiting}

    ${hasCalendars && html`
      <${CalendarsBlock}
        providers=${providers.map(p => ({ ...p, hasOwnApp: ownClients.some(c => c.provider === p.id) }))}
        connections=${connections} busy=${busy} isOperator=${isOperator}
        onConnect=${connect} onChanged=${load} ownApp=${ownAppFor} showToast=${showToast} />
      <${Space} above="section"><${SubHeading} level=${4}>${t('profile.access.cal.others')}<//><//>`}

    ${off && html`<${Note}>${t('profile.access.cxOffStored')}<//>`}
    <${List} cols="name-state" keepCols empty=${t('profile.access.cxEmpty') || 'No connected accounts yet.'}>
      ${connections.filter(c => off || !isCalendarProvider(c.provider)).map(c => html`
        <${Row} key=${c.id} hover>
          <${Name} meta=${`${providerLabel(c.provider, providers.find(p => p.id === c.provider)?.label)}${c.status === 'needs_reauth' && !off ? ' · ' + (t('profile.access.cxNeedsReauth') || 'needs reconnecting') : ''}`}>${c.accountLabel}<//>
          <${Doors}>
            ${c.status === 'needs_reauth' && !off && html`
              <${Action} small row onClick=${() => connect({ id: c.provider })}>${t('profile.access.cxReconnect') || 'Reconnect'}<//>
            `}
            <${Action} small row tone="danger" onClick=${() => revoke(c)}>${t('profile.access.cxDisconnect') || 'Disconnect'}<//>
          <//>
        <//>
      `)}
    <//>

    <${Space} above="section">
      <${SubHeading} level=${4} desc=${t('profile.access.cxAgentsIntro')}>${t('profile.access.cxAgentsTitle') || 'Accounts your agents connected'}<//>
    <//>
    <${List} cols="name-state" keepCols empty=${t('profile.access.cxAgentsEmpty') || 'Your agents have not connected any accounts.'}>
      ${agentConnections.map(c => html`
        <${Row} key=${c.id} hover>
          <${Name} meta=${(isOutsideApp(c) ? t('profile.access.cxAppMeta') || '{provider} · outside app {agent}' : t('profile.access.cxAgentMeta') || '{provider} · agent {agent}').replace('{provider}', providerLabel(c.provider, providers.find(p => p.id === c.provider)?.label)).replace('{agent}', c.agent ?? '')}>${c.accountLabel}<//>
          <${Doors}>
            <${Action} small row tone="danger" onClick=${() => revokeAgent(c)}>${t('profile.access.cxDisconnect') || 'Disconnect'}<//>
          <//>
        <//>
      `)}
    <//>

    ${providers.filter(p => !isCalendarProvider(p.id)).map((p, i) => serviceBlock(p, i, html`
      <${Line} gap="small" above="small">
        ${p.instanceScoped && html`
          <${TextField}
            placeholder=${t('profile.access.cxInstance') || 'instance address, e.g. mastodon.social'}
            ariaLabel=${t('profile.access.cxInstance') || 'instance address, e.g. mastodon.social'}
            value=${instances[p.id] || ''}
            onInput=${v => setInstances({ ...instances, [p.id]: v })} />
        `}
        ${NAMES_AN_ACCOUNT.has(p.id) && html`
          <${TextField}
            placeholder=${t('profile.access.cxPage') || 'page name (optional)'}
            ariaLabel=${t('profile.access.cxPage') || 'page name (optional)'}
            value=${instances[p.id] || ''}
            onInput=${v => setInstances({ ...instances, [p.id]: v })} />
        `}
        ${(p.attachFields || []).map(f => html`
          <${TextField} key=${f.name}
            type=${f.secret ? 'password' : 'text'}
            autoComplete=${f.secret ? 'new-password' : 'off'}
            placeholder=${f.placeholder || f.label}
            ariaLabel=${f.label}
            value=${(fields[p.id] || {})[f.name] || ''}
            onInput=${v => setFields(prev => ({
              ...prev, [p.id]: { ...(prev[p.id] || {}), [f.name]: v },
            }))} />
        `)}
        <${Action} small disabled=${busy === p.id}
          onClick=${() => (p.attachFields ? attach(p) : connect(p))}>
          ${busy === p.id
            ? (t('profile.access.cxConnecting') || 'Connecting…')
            : `${t('profile.access.cxConnect') || 'Connect'} ${providerLabel(p.id, p.label)}`}
        <//>
      <//>
      ${!p.attachFields && ownAppFor(p)}
      ${(NOTES[p.id] || []).map(key => html`
        <${Note} key=${key}>${t('profile.access.' + key)}<//>
      `)}
    `))}
  `;
}

/**
 * "Use your own app" for one provider.
 *
 * WHY A PERSON WOULD WANT THIS. Everyone on a node otherwise reaches a service through one
 * registration: the node's. To that service they are all one application, sharing its rate limit,
 * its reputation and — where posting is charged per call — its bill. Bringing your own means
 * spending your own.
 *
 * CLOSED BY DEFAULT, and only ever shown for a service that uses an authorization round. It is the
 * advanced door, not the front one, and putting a pair of credential fields in front of everybody
 * would teach people that typing secrets into forms is normal.
 */
function OwnApp({ provider, client, open, busy, draft, onToggle, onDraft, onSave, onRemove }) {
  // The node holds no app for this service. Saying so is the difference between a Connect button
  // that mysteriously refuses and one whose refusal has an obvious fix.
  const nodeless = provider.nodeConfigured === false;

  // Indented behind a line at its start (Split side), quiet on purpose: it is the advanced door, and
  // it must not compete with the Connect button that almost everyone wants instead.
  if (client) {
    return html`
      <${Split} side above="small" pad="none" below="medium">
        <${Line} gap="small" wrap>
          <${Note} inline>
            ${t('profile.access.cxOwnActive') || 'Using your own app'} · ${client.clientId}
            ${client.connectionCount > 0 ? ' · ' + (t('profile.access.cxOwnCount')
              || 'accounts connected with this app: {n}').replace('{n}', String(client.connectionCount)) : ''}
          <//>
          <${Action} small onClick=${() => onRemove(client.connectionCount)}>
            ${t('profile.access.cxOwnRemove') || 'Remove app'}
          <//>
        <//>
      <//>
    `;
  }

  return html`
    <${Split} side above="small" pad="none" below="medium" gap="small">
      <${Line} gap="small" wrap>
        ${nodeless && html`
          <${Note} inline>${t('profile.access.cxOwnRequired')
            || 'This server has no app registered at this service. Bring your own and it works anyway.'}<//>
        `}
        <${Action} small onClick=${onToggle} expanded=${open}>
          ${open
            ? (t('profile.access.cxOwnHide') || 'Cancel')
            : (t('profile.access.cxOwnUse') || 'Use your own app')}
        <//>
      <//>
      ${open && html`
        <${Stack} gap="small">
          <${Note}>${t('profile.access.cxOwnWhy')
            || 'Register an app at the service and paste its credentials here. Yours then has its own rate limit, its own reputation and, where posting costs money, its own bill.'}<//>
          <${TextField} autoComplete="off"
            placeholder=${t('profile.access.cxOwnClientId') || 'Client ID'}
            ariaLabel=${t('profile.access.cxOwnClientId') || 'Client ID'}
            value=${draft.clientId || ''}
            onInput=${v => onDraft('clientId', v)} />
          <${TextField} type="password" autoComplete="new-password"
            placeholder=${t('profile.access.cxOwnClientSecret') || 'Client secret'}
            ariaLabel=${t('profile.access.cxOwnClientSecret') || 'Client secret'}
            value=${draft.clientSecret || ''}
            onInput=${v => onDraft('clientSecret', v)} />
          <${Actions}>
            <${Action} small disabled=${busy} onClick=${onSave}>
              ${busy ? (t('profile.access.cxOwnSaving') || 'Saving…') : (t('profile.access.cxOwnSave') || 'Save app')}
            <//>
          <//>
          <${Note}>${t('profile.access.cxOwnKeepsExisting')
            || 'Accounts you already connected keep the app that connected them: a token can only be renewed by the app that issued it. Reconnect one to move it.'}<//>
        <//>
      `}
    <//>
  `;
}
