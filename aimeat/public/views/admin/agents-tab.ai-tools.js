/**
 * @file public/views/admin/agents-tab.ai-tools.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two sections of the Agents page that show which AI tools the people of this
 *   server use (design canvas "Admin: Agentit ja Agentti-integraatio", feature 15).
 *
 *   "AI tools seen": every program that tried to connect, one row each: a person signed in with it,
 *   it registered and nobody finished, or this server refused it. A search and a filter by state;
 *   a row's ways on are approving it (or taking it off the approved programs) and inviting people
 *   to connect it. Under the list, the switch "Allow only approved programs", the approved programs
 *   themselves, and the words a refused program is told. The limits of the list are said on the page.
 *
 *   "Tools outside this server": what the server cannot see by itself, from two sources: what people
 *   answered in the team onboarding (sums by tool name, never a person) and the operator's own list
 *   as CSV. The import and "ask again" are here.
 *
 *   One read, GET /v1/admin/ai-tools, with the question's standing from GET /v1/admin/ai-tools/question;
 *   both re-read on the live domains `ai-tools`, `config` and `organisms`. The two settings are
 *   written through the Config page's own save (saveConfig), so every rule of a setting holds here.
 *   Every part is a library component; the page passes data and writes no class.
 * @structure AiToolsSections({ numbers, switchPage, reload }) · SeenSection · ApprovedBlock · OutsideSection ·
 *   ImportDialog · InviteDialog
 * @usage html`<${AiToolsSections} numbers=${['04', '05']} switchPage=${switchPage} reload=${reload} />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import { h, Fragment } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t, tn } from '/js/i18n.js';
import { date } from '/js/format.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { num, useToast, Toast } from './shared.js';
import { Modal, useConfirm } from '/components/Modal.js';
import { Section } from '/components/Section.js';
import { List, Row as Item, Name, Desc, Doors } from '/components/List.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Mark, Marks } from '/components/Mark.js';
import { Facts } from '/components/Facts.js';
import { TextField, TextArea } from '/components/TextField.js';
import { TagInput } from '/components/TagInput.js';
import { Tabs } from '/components/Tabs.js';
import { Switch } from '/components/Switch.js';
import { SubHeading } from '/components/SubHeading.js';
import { SettingBox } from '/components/Box.js';
import { FileDrop } from '/components/FileDrop.js';
import { Row as Line, Stack } from '/components/Layout.js';
import {
  saveConfig, getAiTools, getAiToolsQuestion, askAiToolsQuestion, importAiTools, inviteToAiTool,
} from '/js/services/admin.js';
import { swallowed } from '/js/swallowed.js';

const html = htm.bind(h);
/** One word of these sections. */
const A = (key, params) => t('dashboard.aiTools.' + key, params);

const SEEN_STATES = ['connected', 'unfinished', 'refused'];
const STATE_TONE = { connected: 'fine', unfinished: 'attention', refused: 'danger', reported: 'off' };
/** The most characters one import takes (services/ai-tools-inventory/import.ts). */
const IMPORT_MAX_CHARS = 512000;

/** What people and the operator's list say of a tool. */
function outsideLine(p) {
  const parts = [];
  if (p.answers) parts.push(tn('dashboard.aiTools.namedIn', p.answers));
  else if (p.answers_fewer_than) parts.push(A('namedInFew', { n: p.answers_fewer_than }));
  if (p.imported_rows) parts.push(tn('dashboard.aiTools.listLines', p.imported_rows, { date: date(p.imported_at) }));
  return parts.join(' ');
}

/** What happened to the program, as one sentence, then what people and the operator's list say of it. */
function seenLine(p) {
  const first = date(p.first_seen);
  const last = date(p.last_seen);
  const happened = p.state === 'connected'
    ? (p.agents
      ? `${tn('dashboard.aiTools.agents', p.agents)}, ${tn('dashboard.aiTools.owners', p.owners)}. ${A('lastSeen', { date: last })}`
      : A('signedInLine', { date: last }))
    : p.state === 'refused' ? A('refusedLine', { date: date(p.refused_at || p.last_seen) })
      : first === last ? A('unfinishedLineDay', { date: last }) : A('unfinishedLine', { first, last });
  return `${happened} ${outsideLine(p)}`.trim();
}

/** The import dialog: paste the list or choose its file. */
function ImportDialog({ open, onClose, onImport }) {
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState('');
  useEffect(() => { if (open) { setCsv(''); setFileName(''); setRefusal(''); } }, [open]);
  const tooLong = csv.length > IMPORT_MAX_CHARS;
  const read = async ([file]) => {
    if (!file) return;
    setFileName(file.name);
    setCsv(await file.text());
    setRefusal('');
  };
  const go = async () => {
    setBusy(true);
    const refused = await onImport(csv);
    setBusy(false);
    if (refused) setRefusal(refused); else onClose();
  };
  return html`
    <${Modal} open=${open} onClose=${onClose} size="md" title=${A('import.title')}
      footer=${html`
        <${Action} small soft disabled=${busy} onClick=${onClose}>${t('common.cancel')}<//>
        <${Loud} control disabled=${busy || !csv.trim() || tooLong} onClick=${go}>${A('import.go')}<//>`}>
      <${Stack} gap="medium">
        <${Note} kind="caption" size="large">${A('import.what')}<//>
        <${FileDrop} button=${A('import.choose')} accept=".csv,.txt,text/csv,text/plain" onFiles=${read} />
        ${fileName ? html`<${Note} kind="meta">${A('import.chosen', { name: fileName, n: num(csv.length) })}<//>` : null}
        <${TextArea} code rows=${8} label=${A('import.paste')} hint=${A('import.pasteHint')} value=${csv}
          placeholder=${'program;last_seen\nPerplexity;2026-11-20\nNotion AI;2026-11-28'}
          invalid=${tooLong || !!refusal}
          message=${tooLong ? { text: A('import.tooLong', { n: num(csv.length), max: num(IMPORT_MAX_CHARS) }), error: true } : refusal ? { text: refusal, error: true } : undefined}
          onInput=${(v) => { setCsv(v); setRefusal(''); }} />
        <${Note} kind="hint">${A('import.kept')}<//>
      <//>
    <//>`;
}

/** The invite dialog: which accounts are asked to connect the program. */
function InviteDialog({ program, onClose, onInvite }) {
  const [owners, setOwners] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (program) setOwners([]); }, [program]);
  const go = async () => {
    setBusy(true);
    const done = await onInvite(program, owners);
    setBusy(false);
    if (done) onClose();
  };
  return html`
    <${Modal} open=${!!program} onClose=${onClose} size="md" title=${A('invite.title', { name: program?.name || '' })}
      footer=${html`
        <${Action} small soft disabled=${busy} onClick=${onClose}>${t('common.cancel')}<//>
        <${Loud} control disabled=${busy || !owners.length} onClick=${go}>${A('invite.go')}<//>`}>
      <${Stack} gap="medium">
        <${Note} kind="caption" size="large">${A('invite.what', { name: program?.name || '' })}<//>
        <${TagInput} lowercase adder label=${A('invite.accounts')} hint=${A('invite.accountsHint')} tags=${owners}
          onChange=${setOwners} placeholder=${A('invite.placeholder')} removeLabel=${A('invite.remove')} />
        <${Note} kind="hint">${A('invite.why')}<//>
      <//>
    <//>`;
}

/** The switch, the approved programs and what a refused program is told. */
function ApprovedBlock({ approved, notOnList, onSwitch, onRemove, onAdd, busy }) {
  const [adding, setAdding] = useState('');
  const add = () => { const id = adding.trim().toLowerCase(); if (id) { onAdd(id); setAdding(''); } };
  return html`
    <${Stack} gap="medium" above="large">
      <${Line} gap="section" align="start" justify="between" wrap>
        <${Stack} gap="none">
          <${SubHeading}>${A('approved.switch')}<//>
          <${Note}>${A('approved.switchHint')}<//>
          ${approved.on && notOnList > 0 ? html`<${Note}>${tn('dashboard.aiTools.approved.cutOff', notOnList)}<//>` : null}
        <//>
        <${Switch} on=${approved.on} disabled=${busy} ariaLabel=${A('approved.switch')} onToggle=${() => onSwitch(!approved.on)} />
      <//>
      <${Facts} rows=${[
        {
          key: 'list', k: A('approved.list'),
          v: approved.list.length
            ? html`<${Marks}>${approved.list.map(id => html`<${Mark} key=${id} tone="sun" onRemove=${() => onRemove(id)} removeLabel=${A('approved.remove', { id })}>${id}<//>`)}<//>`
            : A('approved.none'),
          sub: approved.on && !approved.list.length ? A('approved.emptyOn') : A('approved.listHint'),
          subTone: approved.on && !approved.list.length ? 'notice' : undefined,
        },
        {
          key: 'add', k: A('approved.add'), controls: true,
          v: html`<${TextField} code size="medium" ariaLabel=${A('approved.add')} placeholder="claude-code" value=${adding}
            onInput=${setAdding} onEnter=${add}
            actions=${html`<${Action} small disabled=${busy || !adding.trim()} onClick=${add}>${A('approved.addGo')}<//>`} />`,
        },
        { key: 'told', k: A('approved.told'), v: approved.refused_is_told, sub: A('approved.toldHint') },
      ]} />
    <//>`;
}

function SeenSection({ number, inv, onApprove, onRemove, onAdd, onSwitch, onInvite, busy }) {
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const seen = inv.programs.filter(p => SEEN_STATES.includes(p.state));
  const q = query.trim().toLowerCase();
  const inFilter = (p, f) => f === 'all' || (f === 'stale' ? p.stale : p.state === f);
  const rows = seen.filter(p => inFilter(p, filter) && (!q || p.program.includes(q) || p.name.toLowerCase().includes(q)));
  const chips = ['all', ...SEEN_STATES, 'stale'].map(f => ({
    value: f, label: A('filter.' + f), count: seen.filter(p => inFilter(p, f)).length, attention: f === 'refused',
  }));
  const notOnList = seen.filter(p => p.state === 'connected' && !p.approved).length;
  return html`
    <${Section} id="adm-ag-seen" num=${number} title=${A('seen.title')} count=${seen.length ? num(seen.length) : undefined}>
      <${Note} kind="lead">${A('seen.lead')}<//>
      <${Line} wrap align="end" gap="large" below="medium">
        <${TextField} search id="adm-ag-tools-q" label=${A('seen.find')} value=${query}
          placeholder=${A('seen.findPlaceholder')} onInput=${(v) => setQuery(v)} />
        <${Tabs} tone="filter" kind="toggle" value=${[filter]} label=${A('seen.filterLabel')}
          onSelect=${(f) => setFilter(f || 'all')} items=${chips} />
      <//>
      <${List} cols="name-desc-doors" empty=${seen.length ? A('seen.nothingMatches') : A('seen.empty')}
        head=${[A('seen.colProgram'), A('seen.colWhat'), '']}>
        ${rows.map(p => html`
          <${Item} key=${p.program} faded=${p.stale}>
            <${Name} meta=${p.program} tag=${[
              html`<${Mark} key="state" kind="status" tone=${STATE_TONE[p.state]}>${A('state.' + p.state)}<//>`,
              p.approved ? html`<${Mark} key="approved" tone="sun">${A('state.approved')}<//>` : null,
            ]}>${p.name}<//>
            <${Desc} sub=${p.stale ? A('seen.stale') : undefined}>${seenLine(p)}<//>
            <${Doors}>
              ${p.approved
                ? html`<${Action} small row soft disabled=${busy} onClick=${() => onRemove(p.program)}>${A('seen.takeOff')}<//>`
                : html`<${Action} small row disabled=${busy} onClick=${() => onApprove(p.program)}>${A('seen.approve')}<//>`}
              <${Action} small row soft onClick=${() => onInvite(p)}>${A('seen.invite')}<//>
            <//>
          <//>`)}
      <//>
      <${ApprovedBlock} approved=${inv.approved_clients} notOnList=${notOnList} busy=${busy}
        onSwitch=${onSwitch} onRemove=${onRemove} onAdd=${onAdd} />
      <${Note} kind="aside" size="small"><b>${A('limits.lead')}</b> ${A('limits.text')}<//>
    <//>`;
}

function OutsideSection({ number, inv, question, onInvite, onImportOpen, onAsk, busy }) {
  const reported = inv.programs.filter(p => p.state === 'reported');
  const waiting = question ? question.memberships - question.answers : 0;
  const answersLine = !question || !question.teams ? A('outside.noTeams')
    : A('outside.answers', { answers: num(question.answers), of: num(question.memberships), tools: num(inv.outside.named_by_people) });
  return html`
    <${Section} id="adm-ag-outside" num=${number} title=${A('outside.title')} count=${reported.length ? num(reported.length) : undefined}>
      <${Note} kind="lead">${A('outside.lead')}<//>
      <${Facts} rows=${[
        { key: 'answers', k: A('outside.people'), v: answersLine, sub: A('outside.peopleHint') },
        {
          key: 'list', k: A('outside.imported'),
          v: inv.outside.imported_at ? A('outside.importedYes', { n: num(inv.outside.imported_programs), date: date(inv.outside.imported_at) }) : A('outside.importedNo'),
          missing: !inv.outside.imported_at,
        },
      ]} />
      <${List} cols="name-desc-doors" apart empty=${A('outside.empty')} head=${[A('outside.colTool'), A('outside.colSaid'), '']}>
        ${reported.map(p => html`
          <${Item} key=${p.program} faded=${p.stale}>
            <${Name} meta=${p.program}>${p.name}<//>
            <${Desc} sub=${p.stale ? A('seen.stale') : undefined}>${outsideLine(p)}<//>
            <${Doors}><${Action} small row soft onClick=${() => onInvite(p)}>${A('seen.invite')}<//><//>
          <//>`)}
      <//>
      <${Actions} under>
        <${Loud} control disabled=${busy} onClick=${onImportOpen}>${A('outside.importGo')}<//>
        <${Action} control disabled=${busy || !question || waiting <= 0} onClick=${onAsk}>${A('outside.askGo')}<//>
      <//>
      <${Note} kind="hint">${question && question.teams
        ? (waiting > 0 ? tn('dashboard.aiTools.outside.askHint', waiting) : A('outside.askNobody'))
        : A('outside.askNoTeams')}<//>
    <//>`;
}

export default function AiToolsSections({ numbers = ['04', '05'], reload }) {
  const [inv, setInv] = useState(null);
  const [question, setQuestion] = useState(null);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [inviting, setInviting] = useState(null);
  const [toast, showErr, showOk, clearToast] = useToast();
  const { confirm, ConfirmUI } = useConfirm();

  const load = useCallback(async () => {
    try {
      const [tools, standing] = await Promise.all([
        getAiTools({ limit: 500 }),
        getAiToolsQuestion().catch((err) => { swallowed('ai-tools: question', err); return null; }),
      ]);
      setInv(tools.data);
      setQuestion(standing ? standing.data : null);
    } catch (err) {
      swallowed('ai-tools: load', err);
      setInv(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['ai-tools', 'config', 'organisms'], () => load()), [load]);

  /** One write: its own busy state, its message, and the list read again. */
  const write = async (fn, okWord) => {
    setBusy(true);
    try {
      const word = await fn();
      showOk(word || okWord);
      await load();
      return true;
    } catch (err) {
      swallowed('ai-tools: write', err);
      showErr((err && err.message) || t('common.error'));
      return false;
    } finally { setBusy(false); }
  };
  /** Save settings through the Config page's own route; a refused setting says why. */
  const setting = async (changes) => {
    const r = await saveConfig(changes);
    const refused = (r.data && r.data.errors) || [];
    if (refused.length) throw new Error(refused[0].reason || A('approved.refused'));
    reload?.();
  };
  const list = inv ? inv.approved_clients.list : [];
  const approve = (id) => write(() => setting([{ path: 'agents.approved_client_list', value: [...new Set([...list, id])] }]), A('approved.added', { id }));
  const takeOff = (id) => write(() => setting([{ path: 'agents.approved_client_list', value: list.filter(x => x !== id) }]), A('approved.removed', { id }));
  const flip = (on) => {
    const go = () => write(() => setting([{ path: 'agents.approved_clients', value: on }]), on ? A('approved.nowOn') : A('approved.nowOff'));
    if (!on) return go();
    return confirm(list.length ? A('approved.confirmOn', { n: num(list.length) }) : A('approved.confirmOnEmpty'), go,
      { title: A('approved.switch'), confirmLabel: A('approved.confirmGo'), danger: !list.length });
  };
  /** Answers the refusal to show in the dialog, or '' when the list went in. */
  const doImport = async (csv) => {
    setBusy(true);
    try {
      const r = await importAiTools(csv);
      const d = r.data;
      showOk(A('import.done', { rows: num(d.rows), programs: num(d.programs), added: num(d.added), updated: num(d.updated) }));
      await load();
      return '';
    } catch (err) {
      swallowed('ai-tools: import', err);
      return (err && err.message) || t('common.error');
    } finally { setBusy(false); }
  };
  const invite = (program, owners) => write(async () => {
    const r = await inviteToAiTool(program.program, owners);
    const missing = r.data.owners.filter(o => o.result !== 'invited').map(o => o.owner);
    if (!r.data.invited) throw new Error(A('invite.nobody', { names: missing.join(', ') }));
    return missing.length
      ? A('invite.doneSome', { n: num(r.data.invited), name: program.name, names: missing.join(', ') })
      : tn('dashboard.aiTools.invite.done', r.data.invited, { name: program.name });
  });
  const ask = () => write(async () => {
    const r = await askAiToolsQuestion();
    return tn('dashboard.aiTools.outside.asked', r.data.asked);
  });

  if (inv === null) return html`<${Section} num=${numbers[0]} title=${A('seen.title')}><${Note} kind="loading" /><//>`;
  if (inv === false) return html`<${Section} num=${numbers[0]} title=${A('seen.title')}><${Note} kind="quiet">${A('loadFailed')}<//><//>`;

  return html`
    <${Fragment}>
      <${ConfirmUI} />${toast && html`<${Toast} ...${toast} onDismiss=${clearToast} />`}
      <${SeenSection} number=${numbers[0]} inv=${inv} busy=${busy}
        onApprove=${approve} onRemove=${takeOff} onAdd=${approve} onSwitch=${flip} onInvite=${setInviting} />
      <${OutsideSection} number=${numbers[1]} inv=${inv} question=${question} busy=${busy}
        onInvite=${setInviting} onImportOpen=${() => setImporting(true)} onAsk=${ask} />
      <${SettingBox}><b>${A('chat.lead')}</b> ${A('chat.text')}<//>
      <${Note} kind="hint">${A('who')}<//>
      <${ImportDialog} open=${importing} onClose=${() => setImporting(false)} onImport=${doImport} />
      <${InviteDialog} program=${inviting} onClose=${() => setInviting(null)} onInvite=${invite} />
    <//>`;
}
