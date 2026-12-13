/**
 * @file views/profile/access-tab/mcp-servers.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP servers section — the other MCP servers this account has attached, and the one
 *   place they can all be seen, switched off and removed.
 *
 *   IT LIVES BESIDE CONNECTED ACCOUNTS for the reason that section gives: a person must be able to
 *   find everything they have given a third party in ONE place. These are the same promise pointing
 *   the other way — a credential this node holds so that everything acting for them can use a
 *   server without holding it.
 *
 *   `needs_reauth` is rendered as a BUTTON THAT FIXES IT rather than as an error, copying
 *   connections.js for the same reason: it is the expected end of a token's life, and red turns a
 *   two-click repair into a support question. `unreachable` is the far side being down, which is
 *   somebody else's outage and says so plainly instead of blaming the person.
 *
 *   THE ADDRESS IS SHOWN NOWHERE, because no response carries it. That is deliberate all the way
 *   down: a caller that learns the endpoint can call it directly and leave every gate behind. The
 *   person typed it once; the node keeps it.
 * @structure McpServersSection — GET /v1/mcp-servers, attach, switch off, remove, and the tool list
 *   on demand.
 * @version-history
 *   v1.15.1 — 2026-12-13 — The name field's fallback label is "Display name (optional)".
 *   v1.15.0 — 2026-12-05 — "Show tools" lists each tool on its own line: its name, what it does (the
 *     server's own description, one sentence) and whether it reads or changes something when the
 *     server's annotations say so. It listed the bare names in one line, which told a person nothing.
 *   v1.14.0 — 2026-12-05 — The server's policy line while it takes only the MCP servers its operator
 *     added (GET /v1/mcp-servers `registry_only`): a server of one's own says "not called now" and
 *     attaching is not offered. The calls that were stopped, each with why in words, and the newest
 *     calls with how each ended and its digests (GET /v1/mcp-servers/calls; the words are mcp-calls.js).
 *   v1.13.1 — 2026-12-02 — parseUrl() instead of URL.canParse, which Safari has only from 17.
 *   v1.13.0 — 2026-11-02 — "Connect Atlassian (Jira, Confluence)": attaches the ready-made server by its
 *     template name (POST /v1/mcp-servers { template }) and goes straight on to the sign-in. Shown until
 *     a server called atlassian is attached.
 *   v1.12.0 — 2026-11-02 — A shared server each person signs in to (personalSignIn on the row) says
 *     whether this person has signed in, offers "Sign in with your own account" until they have, and
 *     "Sign out" after (DELETE /v1/mcp-servers/:id/sign-in).
 *   v1.11.2 — 2026-11-02 — "Connect to <host>" goes away once a server of that short name is attached:
 *     the list's rows carry `slug`, and the test read `name`, which they do not have, so the choice
 *     stayed beside the attached server (first-timer round on crew60).
 *   v1.11.1 — 2026-11-01 — The sign-in round returns to /v1/profile?tab=access&section=ac-mcp; the
 *     old '/spa.html#access' showed the place's start page. On a node the store sold the empty list
 *     says "no connections to other services yet" (mcpEmptyPlace), without the word MCP.
 *   v1.11.0 — 2026-11-01 — "Connect to <host>": on a node whose site.build_queue_url names the
 *     builders' node, a ready choice fills the attach form with that node's MCP address and sign-in, so
 *     the owner connects it with their own account ("Rakennamme kanssasi"). Shown until a server of
 *     that short name is attached.
 *   v1.10.2 — 2026-09-28 — No escHtml() on text preact renders: preact escapes text and attributes
 *     itself, so names with a quote or an ampersand showed as &quot; / &amp;.
 *   v1.10.1 — 2026-09-26 — A server's name turns coral under the pointer again, as main's
 *     .mem-item:hover drew it (Row hover; fix pass).
 *   v1.10.0 — 2026-09-26 — Every part is a component that takes data, and the file writes no class
 *     (component plan, page group G3): the servers are a List (the name a key, its slug, tools and
 *     state the meta line, the tool list under the row while it is open), the attach form the Field
 *     family, the toggles say whether they are open (aria-expanded). `inRow` leaves out the heading
 *     and intro where the page's section says them (Access 04; the .ac-kept rule hid them).
 *   v1.9.0 — 2026-09-26 — A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v1.8.0 — 2026-09-26 — A server's name wears the Key's face (.key-name, css/components/key-name.css); .mem-key keeps only its place (a unification: the look most tabs use).
 *   v1.7.0 — 2026-09-25 — The older tabs' remaining help lines are the Hint (.poster-hint); their own sizes and greys go, a place keeps its margin (a unification: the look most tabs use).
 *   v1.6.0 — 2026-09-25 — Every drop-down is the Select field (.select-field, css/components/select-field.css); a place keeps only its width and margin (a unification: the look most tabs use).
 *   v1.5.0 — 2026-09-25 — Every one-line field is the Text field (.og-input); a place keeps only its layout (a unification: the look most tabs use).
 *   v1.4.0 — 2026-09-25 — A delete, revoke or reset link keeps its coral as the action link's danger
 *     tone, .poster-action--danger (Jouni's decision "Action link").
 *   v1.3.0 — 2026-09-25 — Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   v1.2.0 — 2026-09-25 — The loud action is the library's dark block, .poster-slab: the control cut
 *     where it sits in a row of controls or waits to be enabled, the danger tone for a delete that
 *     cannot be undone (Jouni's decision "Loud action").
 *   2026-09-25 -- The lines that say a list is empty (or has nothing to show yet) are the quiet sentence (.poster-quiet, QuietNote), a unification: Jouni's decision "Empty line".
 *   v1.1.0 — 2026-09-16 — Attach and sign-in are not retried. The shared client retries any 5xx, and
 *     attaching stores the row before it answers, so a dead address was retried into "you already
 *     have a server called X". Found by pressing the button in a real browser.
 *   v1.0.0 — 2026-09-16 — Initial (MCP proxy phase 1).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { useConfirm } from '/components/Modal.js';
import { List, Row, Name, Cell, Desc, Doors, More } from '/components/List.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Mark, Label } from '/components/Mark.js';
import { Space } from '/components/Layout.js';
import { dateTime } from '/js/format.js';
import { whoOf, outcomeWord, outcomeTone, whyStopped, digestWords } from './mcp-calls.js';
import { SubHeading } from '/components/SubHeading.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { api, apiGet, apiPatch, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { siteLink, customerNode } from '/js/site.js';
import { parseUrl } from '/js/parse-url.js';

const EMPTY_DRAFT = { name: '', url: '', title: '', token: '', header: '', auth: 'token' };
/** How many stopped calls and how many of the newest calls the section shows at first. */
const STOPPED_ROWS = 5;
const CALL_ROWS = 10;
const G = (key, vars) => t('mcpGateway.own.' + key, vars);

/** The longest sentence a tool's line shows of the server's own description. */
const TOOL_SENTENCE_MAX = 180;

/**
 * What a tool does, in the server's own words cut to one sentence: its description up to the first
 * full stop or line break, and at most 180 characters. Empty when the server gives none.
 */
function toolSentence(tool) {
  const text = String(tool?.description ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const stop = text.search(/[.!?](\s|$)/);
  const first = stop >= 0 ? text.slice(0, stop + 1) : text;
  return first.length > TOOL_SENTENCE_MAX ? `${first.slice(0, TOOL_SENTENCE_MAX - 1).trimEnd()}…` : first;
}

/**
 * Whether a tool reads or changes something, when the server says so in the tool's annotations
 * (MCP: readOnlyHint, destructiveHint). A server that says nothing gets no mark: the node does not guess.
 */
function toolKind(tool) {
  const notes = tool?.annotations;
  if (!notes || typeof notes !== 'object') return null;
  if (notes.readOnlyHint === true) return html`<${Mark} kind="status" tone="fine">${t('profile.access.mcpToolReads') || 'reads only'}<//>`;
  if (notes.destructiveHint === true) return html`<${Mark} kind="status" tone="danger">${t('profile.access.mcpToolDeletes') || 'can delete'}<//>`;
  if (notes.readOnlyHint === false) return html`<${Mark} kind="status" tone="attention">${t('profile.access.mcpToolChanges') || 'changes data'}<//>`;
  return null;
}

/**
 * The builders' node as a ready choice: the origin of site.build_queue_url ("build it with you"), its
 * MCP address and OAuth, so the owner connects it with their own account in two presses. Null on a
 * node with no build queue set.
 */
function buildersServer() {
  const queue = siteLink('buildQueue');
  const parsed = queue ? parseUrl(queue) : null;
  if (!parsed) return null;
  const { origin, hostname } = parsed;
  return { name: hostname.split('.')[0].replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'builders', url: `${origin}/v1/mcp`, title: hostname, auth: 'oauth' };
}

/**
 * @param {{ showToast: Function, inRow?: boolean }} props `inRow`: the section stands inside a page
 *   section that already says its heading and intro (Access, 04), so it leaves out its own.
 */
export function McpServersSection({ showToast, inRow }) {
  const [servers, setServers] = useState([]);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  /** Closed by default: attaching is the rare act, and an open form in front of everybody is noise. */
  const [addOpen, setAddOpen] = useState(false);
  const builders = buildersServer();
  const [busy, setBusy] = useState('');
  /** Which server's tool list is open, and what it holds. One at a time. */
  const [toolsFor, setToolsFor] = useState('');
  const [tools, setTools] = useState([]);
  const [unavailable, setUnavailable] = useState(false);
  /** True while this server takes only the MCP servers its operator added (mcp.remote_registry_only). */
  const [registryOnly, setRegistryOnly] = useState(false);
  /** The account's own calls: the ones that were stopped, and the newest of all with their digests. */
  const [stopped, setStopped] = useState([]);
  const [calls, setCalls] = useState([]);
  const [olderFrom, setOlderFrom] = useState(null);
  const { confirm, ConfirmUI } = useConfirm();

  const load = useCallback(async () => {
    try {
      const list = await apiGet('/v1/mcp-servers');
      // apiGet returns the WHOLE envelope, so the payload is under .data. A level too high yields
      // undefined -> [], which renders as a believable empty state rather than an error.
      setServers(list?.data?.servers || []);
      setRegistryOnly(list?.data?.registry_only === true);
      setUnavailable(false);
    } catch (err) {
      // A caller without the scope, or a node with no encryption key, answers rather than
      // returning nothing. Saying so beats an empty list that reads as "you have none".
      swallowed('mcp-servers-load', err);
      setUnavailable(true);
      return;
    }
    try {
      const [held, newest] = await Promise.all([
        apiGet(`/v1/mcp-servers/calls?only=stopped&limit=${STOPPED_ROWS}`),
        apiGet(`/v1/mcp-servers/calls?limit=${CALL_ROWS}`),
      ]);
      setStopped(held?.data?.calls || []);
      setCalls(newest?.data?.calls || []);
      setOlderFrom(newest?.data?.next || null);
    } catch (err) {
      // The servers are shown without their calls rather than not at all.
      swallowed('mcp-servers-calls', err);
    }
  }, []);

  /** The page of calls before the oldest one shown. */
  const loadOlder = useCallback(async () => {
    if (!olderFrom) return;
    try {
      const older = await apiGet(`/v1/mcp-servers/calls?limit=${CALL_ROWS}&before=${encodeURIComponent(olderFrom)}`);
      setCalls((cur) => [...cur, ...(older?.data?.calls || [])]);
      setOlderFrom(older?.data?.next || null);
    } catch (err) {
      swallowed('mcp-servers-calls-older', err);
    }
  }, [olderFrom]);

  useEffect(() => { void load(); }, [load]);
  // Every tab showing server data re-reads on a live update. This one has a real source: attaching
  // or removing a server emits the `mcp-servers` change domain.
  useEffect(() => {
    const handler = () => void load();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load]);

  /**
   * Send the person to the far side's consent screen.
   *
   * A full page navigation rather than a pop-up: this is the same window they will come back to,
   * the callback redirects them here, and a pop-up would need the COOP dance connections.js
   * documents for a flow that does not need it.
   */
  const authorize = useCallback(async (s) => {
    setBusy(s.id || s.slug);
    try {
      // Not retried: starting a sign-in stores a fresh one-time state on the node, and a retry after a
      // 5xx would start a second round the person never sees.
      const res = await api('/v1/mcp-servers/' + encodeURIComponent(s.id || s.slug) + '/authorize', {
        // Back to this section by the SPA's own route: '/spa.html#access' opened the start page, since
        // the SPA routes by path, and the person lost the thread (commercial's crew52 walk).
        method: 'POST', body: JSON.stringify({ return_url: '/v1/profile?tab=access&section=ac-mcp' }), retries: 0,
      });
      const url = res?.data?.authorize_url;
      if (!url) {
        // The far side needed nobody. Saying so beats silence after a button press.
        showToast(t('profile.access.mcpNoSignInNeeded') || 'That server needed no sign-in. It is ready.');
        await load();
        return;
      }
      window.location.href = url;
    } catch (err) {
      swallowed('mcp-servers-authorize', err);
      showToast(err?.message || t('profile.access.mcpAuthFailed') || 'Could not start the sign-in');
    } finally {
      setBusy('');
    }
  }, [load, showToast]);

  const attach = useCallback(async () => {
    if (!draft.name || !draft.url) {
      showToast(t('profile.access.mcpNeedNameUrl') || 'A server needs a short name and an address.');
      return;
    }
    setBusy('attach');
    try {
      const oauth = draft.auth === 'oauth';
      // NOT RETRIED, and this is the fix for something only a browser showed. The shared client
      // retries any 5xx, and attaching stores the row BEFORE it answers, parked, so an address that
      // does not answer came back 502, was retried, and the retry answered 409. The person was told
      // "you already have a server called X" instead of "X could not be reached". Found 2026-09-16.
      const res = await api('/v1/mcp-servers', {
        method: 'POST',
        body: JSON.stringify({
          name: draft.name.trim(),
          url: draft.url.trim(),
          ...(draft.title ? { title: draft.title } : {}),
          ...(oauth ? { auth: 'oauth' } : {}),
          ...(!oauth && draft.token ? { token: draft.token } : {}),
          ...(!oauth && draft.header ? { header: draft.header } : {}),
        }),
        retries: 0,
      });
      setDraft(EMPTY_DRAFT);
      setAddOpen(false);
      await load();

      if (oauth) {
        // Attached but not yet signed in. Send the person straight on rather than making them find
        // a second button: they came here to connect it, and the consent screen is the rest of that
        // one act.
        await authorize({ id: res?.data?.server?.id, slug: draft.name.trim() });
        return;
      }
      const count = res?.data?.tools?.length ?? 0;
      showToast((t('profile.access.mcpAttached') || 'Attached. {n} tool(s) available.')
        .replace('{n}', String(count)));
    } catch (err) {
      // The node's own sentence is the useful one here: it distinguishes a name already taken from
      // a server that would not answer from a node that cannot hold a secret, and a generic
      // "could not attach" would throw away the only part the person can act on.
      swallowed('mcp-servers-attach', err);
      showToast(err?.message || t('profile.access.mcpAttachFailed') || 'Could not attach that server');
    } finally {
      setBusy('');
    }
  }, [authorize, draft, load, showToast]);

  /**
   * A ready-made server: the node fills the address and the sign-in from its own list
   * (models/mcp-server-templates.ts), so the page sends the template's name and never an address.
   */
  const attachTemplate = useCallback(async (template) => {
    setBusy('attach');
    try {
      const res = await api('/v1/mcp-servers', { method: 'POST', body: JSON.stringify({ template }), retries: 0 });
      await load();
      await authorize({ id: res?.data?.server?.id, slug: res?.data?.server?.slug });
    } catch (err) {
      swallowed('mcp-servers-template', err);
      showToast(err?.message || t('profile.access.mcpAttachFailed') || 'Could not attach that server');
    } finally {
      setBusy('');
    }
  }, [authorize, load, showToast]);

  const toggle = useCallback(async (s) => {
    setBusy(s.id);
    try {
      await apiPatch('/v1/mcp-servers/' + encodeURIComponent(s.id), { enabled: !s.enabled });
      await load();
    } catch (err) {
      swallowed('mcp-servers-toggle', err);
      showToast(t('profile.access.mcpToggleFailed') || 'Could not change that server');
    } finally {
      setBusy('');
    }
  }, [load, showToast]);

  const showTools = useCallback(async (s) => {
    if (toolsFor === s.id) { setToolsFor(''); setTools([]); return; }
    setBusy(s.id);
    try {
      const res = await apiGet('/v1/mcp-servers/' + encodeURIComponent(s.id) + '/tools');
      setTools(res?.data?.tools || []);
      setToolsFor(s.id);
    } catch (err) {
      swallowed('mcp-servers-tools', err);
      showToast(t('profile.access.mcpToolsFailed') || 'Could not read that server just now');
    } finally {
      setBusy('');
    }
  }, [toolsFor, showToast]);

  const remove = useCallback((s) => {
    confirm(
      (t('profile.access.mcpRemoveAsk')
        || 'Remove "{name}"? Everything acting for you loses those tools at once.')
        .replace('{name}', s.slug),
      async () => {
        try {
          await apiDelete('/v1/mcp-servers/' + encodeURIComponent(s.id));
          // Worth saying, because it is what a person cutting access actually cares about: the
          // node forgets its copy, and the far side is still theirs to revoke.
          showToast(t('profile.access.mcpRemoved')
            || 'Removed. A token you made on that server is still yours to revoke there.');
          await load();
        } catch (err) {
          swallowed('mcp-servers-remove', err);
          showToast(t('profile.access.mcpRemoveFailed') || 'Could not remove that server');
        }
      },
      {
        title: t('profile.access.mcpRemove') || 'Remove server',
        confirmLabel: t('profile.access.mcpRemove') || 'Remove server',
        danger: true,
      },
    );
  }, [confirm, load, showToast]);

  /** Sign out of a shared server each person signs in to: only this person's sign-in goes. */
  const signOut = useCallback(async (s) => {
    setBusy(s.id);
    try {
      await apiDelete('/v1/mcp-servers/' + encodeURIComponent(s.id) + '/sign-in');
      showToast(t('profile.access.mcpSignedOut')
        || 'Signed out. Access you granted in that service is still yours to revoke there.');
      await load();
    } catch (err) {
      swallowed('mcp-servers-sign-out', err);
      showToast(err?.message || t('profile.access.mcpSignOutFailed') || 'Could not sign out');
    } finally {
      setBusy('');
    }
  }, [load, showToast]);

  if (unavailable) return null;

  /** A shared server each person signs in to, and whether this person's sign-in works now. */
  const personal = (s) => s.personalSignIn || null;
  const needsOwnSignIn = (s) => !!personal(s) && (!personal(s).signedIn || personal(s).status === 'needs_reauth');

  /** One line saying what is wrong, when something is. Never a colour on its own. */
  const statusNote = (s) => {
    if (!s.enabled) return t('profile.access.mcpOff') || 'switched off';
    // A server the person or a group attached is listed and not called while only the operator's are.
    if (registryOnly && s.ownership !== 'node') return G('heldBack');
    if (personal(s)) {
      if (personal(s).signedIn && needsOwnSignIn(s)) return t('profile.access.mcpPersonalStopped') || 'your sign-in stopped working';
      if (needsOwnSignIn(s)) return t('profile.access.mcpPersonalNeedsSignIn') || 'everyone signs in with their own account';
      return t('profile.access.mcpPersonalSignedIn') || 'signed in with your own account';
    }
    if (s.status === 'needs_reauth') return t('profile.access.mcpNeedsReauth') || 'needs connecting again';
    if (s.status === 'unreachable') return t('profile.access.mcpUnreachable') || 'not answering';
    return '';
  };

  return html`
    <${ConfirmUI} />
    ${inRow ? null : html`<${SubHeading} level=${3}>${t('profile.access.mcpTitle') || 'MCP servers'}<//>
      <${Note}>${t('profile.access.mcpIntro')
        || 'Other MCP servers you have attached. Your AI, your agents and your apps can use them, and the credential stays here in your own AIMEAT: nothing acting for you ever sees it.'}<//>`}

    ${registryOnly ? html`<${Note} kind="state"><b>${G('policy')}</b> ${G('policySub')}<//>` : null}

    <${List} cols="name-doors" empty=${t(customerNode() ? 'profile.access.mcpEmptyPlace' : 'profile.access.mcpEmpty') || 'No MCP servers attached yet.'}>
      ${servers.map(s => html`
        <${Row} key=${s.id} hover below=${toolsFor === s.id ? (tools.length ? html`
          <${List} cols="name-kind-words" dense>
            ${tools.map(x => html`
              <${Row} key=${x.name}>
                <${Name} code>${x.name}<//>
                <${Cell} line>${toolKind(x)}<//>
                <${Desc} faint=${!toolSentence(x)}>${toolSentence(x) || (t('profile.access.mcpToolNoDesc') || 'The server does not say what this tool does.')}<//>
              <//>`)}
          <//>` : html`
          <${Note} kind="meta">${t('profile.access.mcpNoTools') || 'This server offers no tools right now.'}<//>`) : null}>
          <${Name} asKey meta=${`${s.slug ?? ''} · ${(t('profile.access.mcpToolCount') || '{n} tools')
            .replace('{n}', String(s.toolCount))}${statusNote(s) ? ' · ' + statusNote(s) : ''}`}>${s.title || s.slug}<//>
          <${Doors}>
            ${!personal(s) && s.status === 'needs_reauth' && html`
              <${Action} small row disabled=${busy === s.id} onClick=${() => authorize(s)}>
                ${t('profile.access.mcpSignIn') || 'Sign in'}
              <//>
            `}
            ${needsOwnSignIn(s) && html`
              <${Action} small row disabled=${busy === s.id} onClick=${() => authorize(s)}>
                ${t('profile.access.mcpSignInOwn') || 'Sign in with your own account'}
              <//>
            `}
            ${personal(s) && personal(s).signedIn && html`
              <${Action} small row disabled=${busy === s.id} onClick=${() => signOut(s)}>
                ${t('profile.access.mcpSignOut') || 'Sign out'}
              <//>
            `}
            <${Action} small row expanded=${toolsFor === s.id} disabled=${busy === s.id} onClick=${() => showTools(s)}>
              ${toolsFor === s.id
                ? (t('profile.access.mcpHideTools') || 'Hide tools')
                : (t('profile.access.mcpShowTools') || 'Show tools')}
            <//>
            <${Action} small row disabled=${busy === s.id} onClick=${() => toggle(s)}>
              ${s.enabled ? (t('profile.access.mcpSwitchOff') || 'Switch off') : (t('profile.access.mcpSwitchOn') || 'Switch on')}
            <//>
            <${Action} small row tone="danger" onClick=${() => remove(s)}>
              ${t('profile.access.mcpRemove') || 'Remove server'}
            <//>
          <//>
        <//>
      `)}
    <//>

    ${registryOnly ? null : html`<${Actions}>
      ${!addOpen && !servers.some(s => s.slug === 'atlassian') && html`
        <${Action} small disabled=${busy === 'attach'} onClick=${() => attachTemplate('atlassian')}>
          ${t('profile.access.mcpConnectAtlassian') || 'Connect Atlassian (Jira, Confluence)'}
        <//>`}
      ${builders && !addOpen && !servers.some(s => s.slug === builders.name) && html`
        <${Action} small onClick=${() => { setDraft({ ...EMPTY_DRAFT, ...builders }); setAddOpen(true); }}>
          ${(t('profile.access.mcpConnectBuilders') || 'Connect to {host}').replace('{host}', builders.title)}
        <//>`}
      <${Action} small expanded=${addOpen} onClick=${() => { if (addOpen) setDraft(EMPTY_DRAFT); setAddOpen(!addOpen); }}>
        ${addOpen ? (t('profile.access.mcpCancel') || 'Cancel') : (t('profile.access.mcpAdd') || 'Attach a server')}
      <//>
    <//>`}

    ${addOpen && !registryOnly && html`
      <${Fields}>
        <${TextField} placeholder=${t('profile.access.mcpName') || 'Short name, e.g. jira'}
          ariaLabel=${t('profile.access.mcpName') || 'Short name, e.g. jira'}
          value=${draft.name} onInput=${v => setDraft({ ...draft, name: v })} />
        <${TextField} placeholder=${t('profile.access.mcpUrl') || 'Address (https)'}
          ariaLabel=${t('profile.access.mcpUrl') || 'Address (https)'}
          value=${draft.url} onInput=${v => setDraft({ ...draft, url: v })} />
        <${TextField} placeholder=${t('profile.access.mcpTitleField') || 'Display name (optional)'}
          ariaLabel=${t('profile.access.mcpTitleField') || 'Display name (optional)'}
          value=${draft.title} onInput=${v => setDraft({ ...draft, title: v })} />
        <${Select} fit value=${draft.auth} onChange=${v => setDraft({ ...draft, auth: v })}
          options=${[['token', t('profile.access.mcpAuthToken') || 'It gave me a token'], ['oauth', t('profile.access.mcpAuthOauth') || 'I sign in to it']]} />
        ${draft.auth === 'token' && html`
          <${TextField} type="password" autoComplete="off"
            placeholder=${t('profile.access.mcpToken') || 'Token, if it needs one'}
            ariaLabel=${t('profile.access.mcpToken') || 'Token, if it needs one'}
            value=${draft.token} onInput=${v => setDraft({ ...draft, token: v })} />
          <${TextField} placeholder=${t('profile.access.mcpHeader') || 'Header for the token (optional)'}
            ariaLabel=${t('profile.access.mcpHeader') || 'Header for the token (optional)'}
            value=${draft.header} onInput=${v => setDraft({ ...draft, header: v })} />
        `}
        <${Note}>${t('profile.access.mcpAddNote')
          || 'The address is checked before anything is saved, so a wrong address or token is reported now. The token is encrypted here and never shown again.'}<//>
        <${FormActions}>
          <${Loud} control disabled=${busy === 'attach'} onClick=${attach}>
            ${busy === 'attach'
              ? (t('profile.access.mcpChecking') || 'Checking the server…')
              : (t('profile.access.mcpAttach') || 'Attach')}
          <//>
        <//>
      <//>
    `}

    ${stopped.length ? html`
      <${Space} above="section">
        <${Label} block>${G('stoppedTitle')}<//>
        <${List} cols="name" rows=${stopped} render=${(c, i) => html`
          <${Row} key=${`${c.at}|${i}`}>
            <${Name} meta=${`${c.server}${c.tool ? ' / ' + c.tool : ''} · ${whoOf(c)}`} desc=${whyStopped(c, { own: true })}>
              ${G('stoppedOn', { date: dateTime(c.at) })}
            <//>
          <//>`} />
      <//>` : null}

    ${calls.length ? html`
      <${Space} above="section">
        <${Label} block>${G('callsTitle')}<//>
        <${List} cols="name-state" rows=${calls} render=${(c, i) => html`
          <${Row} key=${`${c.at}|${i}`}>
            <${Name} asKey meta=${[dateTime(c.at), whoOf(c), digestWords(c)].filter(Boolean).join(' · ')}>
              ${c.server}${c.tool ? ' / ' + c.tool : ''}
            <//>
            <${Cell} line><${Mark} kind="status" tone=${outcomeTone(c)}>${outcomeWord(c)}<//><//>
          <//>`} />
        <${More} label=${G('more')} onMore=${olderFrom ? loadOlder : null} />
        <${Note}>${G('digestNote')}<//>
      <//>` : null}
  `;
}
