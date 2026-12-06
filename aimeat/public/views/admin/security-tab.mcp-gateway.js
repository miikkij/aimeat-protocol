/**
 * @file security-tab.mcp-gateway.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The admin Security page's section on outside MCP servers: what may leave this server
 *   through a call an AI makes to an attached MCP server. It reads the `gateway` of
 *   GET /v1/admin/usage/calls?surface=mcp-remote (the three settings, how many servers people and groups attached themselves, the counts of the last
 *   seven days, the reasons for a stop, the newest calls and the newest stopped calls) and
 *   GET /v1/mcp-servers/node (the server's own list), the same answers an operator's AI gets.
 *
 *   What it shows, in this order: the three settings as switches, each with what it does and what
 *   switching it costs today (mcp.remote_registry_only, mcp.remote_classification_check,
 *   mcp.remote_digests, saved through PUT /v1/admin/config; the three changes that cost something ask
 *   first); the week's count and the most common reason for a stop; the server's own list, where a
 *   server is added, switched off and removed; the calls this server did not send, each with its
 *   classification, the rule that found the content and the reason in words, never the content; the
 *   newest calls with how each ended and its digests; what a digest shows and what it does not; and
 *   what the check does not see, as plain sentences.
 * @structure McpGatewaySection({ number, switchPage, confirm, onOk, onError }) · settingRows ·
 *   ServerList · AddServer · stoppedList · callsList
 * @usage html`<${McpGatewaySection} number=${n()} switchPage=${switchPage} confirm=${confirm} onOk=${showOk} onError=${showErr} />`
 * @version-history
 *   v1.0.1 — 2026-12-06 — Reads the calls from the raw drill's `gateway` (GET /v1/admin/usage/calls),
 *     the one read of the rows; GET /v1/mcp-servers/node/calls is gone. Nothing on the page changes.
 *   v1.0.0 — 2026-12-05 — Initial (wish-mcp-yhdysk-yt-v-l-htev-n-sis-ll-n-tarkistus-ja-vain-luettelo).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { api, apiGet, apiPatch, apiDelete } from '/js/api.js';
import { saveConfig } from '/js/services/admin.js';
import { num } from './shared.js';
import { whenText } from './security-tab.refusals.js';
import { whoOf, labelOf, outcomeWord, outcomeTone, whyStopped, reasonWord, shortDigest } from '../profile/access-tab/mcp-calls.js';
import { Who, More } from '/components/List.js';
import { Section } from '/components/Section.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Mark, Label } from '/components/Mark.js';
import { Readings } from '/components/Readings.js';
import { Facts } from '/components/Facts.js';
import { Switch } from '/components/Switch.js';
import { List, Row, Name, When, Cell, Desc, Doors } from '/components/List.js';
import { Space } from '/components/Layout.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';

const html = htm.bind(h);
const S = (key, params) => t('mcpGateway.admin.' + key, params);
const W = (key, params) => t('mcpGateway.words.' + key, params);
const errText = (e) => (e && (e.message || e.code)) || t('common.error');

/** The window the section reads, and how many rows of each list it shows. */
const DAYS = 7;
const ROWS = 30;
/** How many rows of a list show before "show all". */
const FIRST = 8;
/** The most characters of a call's arguments the rules read, and of a value a digest covers (the server's ceilings). */
const RULES_READ_CHARS = 200000;
const DIGEST_CHARS = 1048576;
const EMPTY_DRAFT = { name: '', url: '', title: '', token: '' };

/**
 * The three settings as rows: the name, what the setting does now and what switching it costs, and
 * the switch. `flip(path, value, ask)` saves; `ask` is the question for a change that costs something.
 */
function settingRows(v, busy, flip, switchPage) {
  const s = v.settings;
  const attached = (v.attached?.own || 0) + (v.attached?.group || 0);
  const sw = (on, path, ask) => html`<${Switch} on=${on} disabled=${busy === path} label=${S(on ? 'on' : 'off')}
    onToggle=${() => flip(path, !on, ask)} />`;
  const cost = attached === 0 ? S('registryCostNone')
    : s.registry_only ? S(attached === 1 ? 'registryCostOnOne' : 'registryCostOn', { n: num(attached) })
      : S(attached === 1 ? 'registryCostOffOne' : 'registryCostOff', { n: num(attached) });
  const clsOff = s.classification_mode === 'off';
  return [
    {
      key: 'registry', name: S('registryName'),
      why: `${S(s.registry_only ? 'registryOn' : 'registryOff')} ${cost}`,
      end: sw(s.registry_only, 'mcp.remote_registry_only', s.registry_only ? null : S('registryAsk')),
    },
    {
      key: 'check', name: S('checkName'), why: S('checkWhy'),
      end: sw(s.classification_check, 'mcp.remote_classification_check', s.classification_check ? S('checkAsk') : null),
      children: s.classification_mode === 'all' ? null : html`
        <${Note} kind="state" tone=${clsOff ? 'attention' : undefined}>
          ${clsOff ? S('checkClsOff', { config: t('dashboard.config') }) : S('checkClsOwner')}
          ${clsOff ? html` <${Action} small soft onClick=${() => switchPage('config')}>${t('dashboard.config')}<//>` : null}
        <//>`,
    },
    {
      key: 'digests', name: S('digestsName'), why: S('digestsWhy'), last: true,
      end: sw(s.digests, 'mcp.remote_digests', s.digests ? S('digestsAsk') : null),
    },
  ];
}

/** The week in two facts: how many calls and how many were stopped, and the most common reason. */
function weekFacts(v) {
  const top = v.reasons?.[0];
  return [
    {
      k: S('window', { days: num(v.days) }),
      v: S(v.stoppedAtLeast ? 'windowAtLeast' : 'windowValue', { total: num(v.total), stopped: num(v.stopped) }),
      sub: v.unchecked ? S('uncheckedSub', { n: num(v.unchecked) }) : undefined,
    },
    {
      k: S('topReason'),
      v: top ? S('topReasonValue', { reason: reasonWord(top), n: num(top.count) }) : S('topReasonNone'),
      missing: !top,
    },
  ];
}

/** Who may use a server of the server's own list, in words. */
function availabilityWords(srv) {
  if (srv.availability === 'all-owners') return S('everyone');
  if (srv.availability === 'allowlist' && srv.allowlist?.length) return S('named', { n: num(srv.allowlist.length) });
  return S('nobody');
}

/** A server's state as a status mark: on, off, waiting for a sign-in, or not answering. */
function serverState(srv) {
  if (!srv.enabled) return html`<${Mark} kind="status" tone="off">${S('stateOff')}<//>`;
  if (srv.status === 'needs_reauth') return html`<${Mark} kind="status" tone="attention">${S('stateSignIn')}<//>`;
  if (srv.status === 'unreachable') return html`<${Mark} kind="status" tone="attention">${S('stateDown')}<//>`;
  return html`<${Mark} kind="status" tone="fine">${S('stateOn')}<//>`;
}

/** The server's own list: each server with who may use it and its state, switched off or removed here. */
function ServerList({ servers, registryOnly, busy, onToggle, onRemove }) {
  return html`
    <${List} cols="name-desc-state-doors" labels empty=${S(registryOnly ? 'serversEmptyOn' : 'serversEmptyOff')}
      head=${[S('col.server'), S('col.who'), S('col.state'), '']}
      rows=${servers} render=${(srv) => html`
        <${Row} key=${srv.id} faded=${!srv.enabled}>
          <${Name} asKey meta=${`${srv.slug} · ${S('toolCount', { n: num(srv.toolCount ?? 0) })}`}>${srv.title || srv.slug}<//>
          <${Desc}>${availabilityWords(srv)}<//>
          <${Cell} line>${serverState(srv)}<//>
          <${Doors}>
            <${Action} small row disabled=${busy === srv.id} onClick=${() => onToggle(srv)}>${S(srv.enabled ? 'switchOff' : 'switchOn')}<//>
            <${Action} small row tone="danger" disabled=${busy === srv.id} onClick=${() => onRemove(srv)}>${S('remove')}<//>
          <//>
        <//>`} />`;
}

/** The form that adds a server to the server's own list: a short name, an address, a name to show, a token. */
function AddServer({ draft, set, busy, onSave }) {
  return html`
    <${Fields}>
      <${TextField} placeholder=${S('addName')} ariaLabel=${S('addName')} value=${draft.name} onInput=${(v) => set({ name: v })} />
      <${TextField} placeholder=${S('addUrl')} ariaLabel=${S('addUrl')} value=${draft.url} onInput=${(v) => set({ url: v })} />
      <${TextField} placeholder=${S('addTitle')} ariaLabel=${S('addTitle')} value=${draft.title} onInput=${(v) => set({ title: v })} />
      <${TextField} type="password" autoComplete="off" placeholder=${S('addToken')} ariaLabel=${S('addToken')}
        value=${draft.token} onInput=${(v) => set({ token: v })} />
      <${Note}>${S('addNote')}<//>
      <${FormActions}>
        <${Loud} control disabled=${busy} onClick=${onSave}>${busy ? S('adding') : S('addSave')}<//>
      <//>
    <//>`;
}

/** The server and the tool of a call as one identifier. */
const callName = (c) => `${c.server}${c.tool ? ' / ' + c.tool : ''}`;

/**
 * The calls this server did not send, newest first: when, and why in words (who called, the
 * classification the content read as and the rule that found it), with the server, the tool and the
 * account on the line under it. The row has no content to show.
 */
function stoppedList(rows, days) {
  return html`
    <${List} cols="when-words" empty=${S('stoppedEmpty', { days: num(days) })}
      head=${[S('col.time'), S('col.why')]}
      rows=${rows} render=${(c, i) => html`
        <${Row} key=${`${c.at}|${c.actor}|${i}`}>
          <${When}>${whenText(c.at)}<//>
          <${Desc} sub=${[callName(c), whoOf(c), c.account, labelOf(c)].filter(Boolean).join(' · ')}>${whyStopped(c)}<//>
        <//>`} />`;
}

/** The call's digests and the size of its answer as one line: what was sent, what came back, how long it was. */
function digestLine(c) {
  const cut = (on) => (on ? ` (${W('digestCut')})` : '');
  return [
    c.argsDigest ? W('digestSent', { digest: shortDigest(c.argsDigest) }) + cut(c.argsDigestCut) : '',
    c.resultDigest ? W('digestAnswer', { digest: shortDigest(c.resultDigest) }) + cut(c.resultDigestCut) : '',
    c.outcome === 'sent' ? S('answerChars', { n: num(c.answerChars) }) : S('noAnswer'),
  ].filter(Boolean).join(' · ');
}

/** The newest calls of every account: when, how it ended, the server and tool with the digests under them, and who called. */
function callsList(rows, days) {
  return html`
    <${List} cols="when-kind-name-who" empty=${S('callsEmpty', { days: num(days) })}
      head=${[S('col.time'), S('col.outcome'), S('col.call'), S('col.caller')]}
      rows=${rows} render=${(c, i) => html`
        <${Row} key=${`${c.at}|${c.actor}|${i}`}>
          <${When}>${whenText(c.at)}<//>
          <${Cell} line>
            <${Mark} kind="status" tone=${outcomeTone(c)}>${outcomeWord(c)}<//>
          <//>
          <${Name} asKey meta=${[digestLine(c), c.unchecked ? W('unchecked') : ''].filter(Boolean).join(' · ')} warn=${!!c.unchecked}
            title=${[c.argsDigest, c.resultDigest].filter(Boolean).join(' · ') || undefined}>${callName(c)}<//>
          <${Who} sub=${c.account} title=${c.actor}>${whoOf(c)}<//>
        <//>`} />`;
}

/** What the check does not see, one sentence a row. */
function limitRows() {
  return [
    { key: 'default', s: S('limitDefault') },
    { key: 'rules', s: S('limitRules') },
    { key: 'length', s: S('limitLength', { n: num(RULES_READ_CHARS) }) },
    { key: 'person', s: S('limitPerson') },
    { key: 'answer', s: S('limitAnswer') },
    { key: 'time', s: S('limitTime') },
  ];
}

export function McpGatewaySection({ number, switchPage, confirm, onOk, onError }) {
  const [view, setView] = useState(null);
  const [servers, setServers] = useState([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  /** Which of the two call lists show every row they read: 'stopped', 'calls'. */
  const [whole, setWhole] = useState({});

  const load = useCallback(async () => {
    try {
      const [calls, list] = await Promise.all([
        apiGet(`/v1/admin/usage/calls?surface=mcp-remote&days=${DAYS}&limit=${ROWS}`),
        apiGet('/v1/mcp-servers/node'),
      ]);
      setView(calls?.data?.gateway || null);
      setServers(list?.data?.servers || []);
      setFailed(!calls?.data?.gateway);
    } catch (e) { setFailed(true); onError(errText(e)); }
  // onError is re-created by the page each render; listing it would re-create load every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { load(); }, [load]);
  const again = useRef(null);
  again.current = load;
  // A setting changed, a server was attached or removed, or a call was stopped: read again.
  useEffect(() => onLiveUpdate(['config', 'mcp-servers'], () => again.current()), []);

  /** Save one of the three settings; a change that costs something asks first. */
  const flip = (path, value, ask) => {
    const run = async () => {
      setBusy(path);
      try { await saveConfig([{ path, value }]); await load(); onOk(S('saved')); }
      catch (e) { onError(errText(e)); }
      setBusy('');
    };
    if (ask) confirm(ask, run, { title: S('title') }); else run();
  };

  const toggleServer = async (srv) => {
    setBusy(srv.id);
    try { await apiPatch('/v1/mcp-servers/node/' + encodeURIComponent(srv.id), { enabled: !srv.enabled }); await load(); }
    catch (e) { onError(errText(e)); }
    setBusy('');
  };
  const removeServer = (srv) => confirm(S('removeAsk', { name: srv.title || srv.slug }), async () => {
    try { await apiDelete('/v1/mcp-servers/node/' + encodeURIComponent(srv.id)); await load(); onOk(S('removed')); }
    catch (e) { onError(errText(e)); }
  }, { title: S('title'), danger: true });

  const addServer = async () => {
    if (!draft.name.trim() || !draft.url.trim()) { onError(S('addNeed')); return; }
    setBusy('add');
    try {
      // Not retried: the server stores the row before it answers, so a retry after a 5xx would find
      // the name taken and say that instead of what went wrong (views/profile/access-tab/mcp-servers.js).
      const res = await api('/v1/mcp-servers/node', {
        method: 'POST', retries: 0,
        body: JSON.stringify({
          name: draft.name.trim(), url: draft.url.trim(), availability: 'all-owners',
          ...(draft.title.trim() ? { title: draft.title.trim() } : {}),
          ...(draft.token ? { token: draft.token } : {}),
        }),
      });
      setDraft(EMPTY_DRAFT);
      setAddOpen(false);
      await load();
      onOk(S('added', { n: num(res?.data?.tools?.length ?? 0) }));
    } catch (e) { onError(errText(e)); }
    setBusy('');
  };

  /** The first rows of a list, or all the rows read once "show all" was pressed. */
  const shown = (key, rows) => ((rows || []).length > FIRST && !whole[key] ? rows.slice(0, FIRST) : rows || []);
  const moreOf = (key, rows) => ((rows || []).length > FIRST && !whole[key]
    ? html`<${More} label=${S('showAll', { n: num(rows.length) })} onMore=${() => setWhole((w) => ({ ...w, [key]: true }))} />` : null);

  return html`
    <${Section} id="adm-sec-mcp" num=${number} title=${S('title')}
      doors=${html`<${Action} small soft onClick=${() => switchPage('config')}>${t('dashboard.config')}<//>`}>
      <${Note} kind="lead">${S('lead')}<//>
      ${!view ? (failed ? html`<${Note} kind="quiet">${S('loadFailed')}<//>` : html`<${Note} kind="loading" />`) : html`
        <${Readings} rows=${settingRows(view, busy, flip, switchPage)} />
        <${Space} above="section">
          <${Facts} rows=${weekFacts(view)} />
        <//>

        <${Space} above="section">
          <${Label} block>${S('servers', { n: num(servers.length) })}<//>
          <${ServerList} servers=${servers} registryOnly=${view.settings.registry_only} busy=${busy}
            onToggle=${toggleServer} onRemove=${removeServer} />
          <${Actions}>
            <${Action} small expanded=${addOpen} onClick=${() => { if (addOpen) setDraft(EMPTY_DRAFT); setAddOpen(!addOpen); }}>
              ${addOpen ? S('cancel') : S('add')}
            <//>
          <//>
          ${addOpen ? html`<${AddServer} draft=${draft} set=${(patch) => setDraft((cur) => ({ ...cur, ...patch }))}
            busy=${busy === 'add'} onSave=${addServer} />` : null}
        <//>

        <${Space} above="section">
          <${Label} block>${S('stoppedTitle')}<//>
          ${stoppedList(shown('stopped', view.stoppedCalls), view.days)}
          ${moreOf('stopped', view.stoppedCalls)}
          <${Note} kind="hint">${S('stoppedNote')}<//>
        <//>

        <${Space} above="section">
          <${Label} block>${S('callsTitle')}<//>
          ${callsList(shown('calls', view.calls), view.days)}
          ${moreOf('calls', view.calls)}
          <${Note} kind="hint">${S('digestNote', { max: num(DIGEST_CHARS) })}<//>
        <//>

        <${Space} above="section">
          <${Label} block>${S('limitsTitle')}<//>
          <${List} cols="name" rows=${limitRows()} render=${(r) => html`<${Row} key=${r.key}><${Cell}>${r.s}<//><//>`} />
        <//>`}
    <//>`;
}
