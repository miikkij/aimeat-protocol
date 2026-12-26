/**
 * @file config-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Admin dashboard Config tab in the poster face (design canvas "AIMEAT Hallinnan
 *   kolme sivua") — renders the mutable node config schema (GET /v1/admin/config) with per-type
 *   editors and persists changes via PUT /v1/admin/config.
 *
 *   THREE THINGS THIS PAGE HAS TO SOLVE BEYOND SHOWING FIELDS.
 *
 *   Finding one. Nearly three hundred fields in fifty sections. The page carries a SEARCH that
 *   filters by the human name, the raw key and the description, an "only changed" filter that
 *   shows what this node has been tuned away from its defaults (the source every row already
 *   carries), and a sticky index of the domains and groups in place of the old chip cloud.
 *
 *   Knowing what a field IS. Every field has carried a description since the schema was written,
 *   and the page used to hide it under the mouse as a title tooltip. It is printed under the
 *   name now, translated where a translation exists (dashboard.cfgDesc_*), the schema's English
 *   otherwise.
 *
 *   Knowing you have unsaved work. The pinned row (v2.1.0) stays exactly as it was: on screen
 *   wherever you edit, counting what is unsaved, each change as old → new on request.
 *
 *   The layout (the pinned row, the index, one line per setting, the old → new list) is
 *   components/SettingsIndex.js; this file gives it the schema as data.
 * @structure
 *   - ./config-layout.js — the grouping behind the index: the headings, the groups under each in a
 *     set order, the groups that collect several sections, and the parts of a group
 *   - partLabel — the sub-heading of one part of a group
 *   - choiceLabel / shownIn — a fixed value in words
 *   - rangeWords — a number's range as "recommended …" or "allowed …"
 *   - rangeMin / refusalWords — why the node did not save a value, in the page's language
 *   - fieldEditor — one field's editor by its type (a Select when the field has choices)
 *   - configLabel / configGroupLabel — a setting's and a group's name, for the admin menu find too
 *   - ConfigTab (default)
 * @version-history
 *   2026-12-26 -- The source badge has a value the server's mode gave (consumer accounts phase 4).
 *   2026-12-25 -- A value refused inside its stated range is answered with the node's own reason
 *     (security review, item 52.3).
 *   2026-12-23 -- A refusal the node begins with "Not saved:" says so once.
 *   2026-12-21 -- A secret's field stands in a form of its own (TextField ownForm): Chrome logged
 *     "[DOM] Password field is not contained in a form" once for each secret on the page.
 *   2026-12-19 -- The index in the order an operator needs it: eleven headings in place of eight, the
 *     groups under a heading in a set order (they stood in the schema's), the groups an operator sets
 *     first listed at the top of the index, sections of one or two settings shown as parts of a
 *     neighbour, and the five largest sections divided into parts under a SubHeading. The data and
 *     its functions moved to ./config-layout.js, which `pnpm check:config-tab` loads.
 *   2026-12-17 -- The usage watch's settings (usage_watch) stand with Identity and security.
 *   2026-12-14 -- A text setting's field is kept out of password managers (TextField noManager), and a
 *     secret's field says new-password (TextField v1.9.0): the browser filled the operator's sign-in
 *     name and password into two Support settings.
 *   2026-12-11 -- The `support` section (the Support item's switch and the node that answers this
 *     node's support) stands in Integrations, after Email and Push.
 *   2026-12-06 -- The `companies` section (checking a company's business ID and VAT ID from the public
 *     registers) stands in Identity and access, beside compliance.
 *   2026-12-01 -- The app_domains section (apps on their owners' own domains) under Integrations.
 *   2026-11-26 -- The Agents group shows the operator services' accounts and the operator's switch per account
 *     under its settings (config-operator-services.js).
 *   2026-11-26 -- A row the admin view marks `json: true` (a list of JSON objects: agents.operator_services,
 *     site.contacts) is edited as pretty-printed JSON and sent as the parsed list (./config-json-list.js); a
 *     text that does not parse is refused on its line and not sent, and the node's refusal is shown as it is.
 *     It had been edited one item per line, which showed and would have saved "[object Object]".
 *   2026-11-21 -- The `content_risk` group in the AI domain: the content risk marks' switch, defaults and floors.
 *   2026-11-15 -- consent.app_party_max in Data out, after the signup hours: the most people one app holds.
 *   2026-11-14 -- The `help` section (Ask someone who knows) stands in Money and pacing, beside the morsel policy.
 *   2026-11-14 -- The `compliance` section (compliance.balancing_test) stands in Identity and access, beside classification.
 *   2026-11-07 -- The `csm` section (csm.default_visibility, who reads a new data description) stands
 *     under Integrations, beside the outbound connections.
 *   2026-11-05 -- The "Node" group shows the data keys and the re-encrypt job under its settings
 *     (config-key-ring.js; codebase analysis 2026-11-03, decision 4a of 2026-11-05).
 *   2026-11-02 -- secaudit2026nov02d round 13: the "Data out" group shows the two settings of app
 *     signups (consent.app_party_signups_per_hour, consent.app_party_pending_hours) after app
 *     registration without an account.
 *   2026-11-01 -- The "Data out" group (design canvas "Data ulos", board Admin-Config; WP9b): PAGE_GROUPS
 *     collects data intermediation, app registration without an account, the whole `dataspace` section
 *     and the longest share into one group of its own domain, in the board's order, with the stored
 *     dot-paths unchanged; its section action (config-data-out.js) shows the Dataspace Protocol status,
 *     the outside parties' figures, the apps that ask to let people register, and the DCAT feed.
 *   2026-11-01 -- The `dataspace` section (the Dataspace Protocol provider) sits under identity, after
 *     consent (plan doc-mvwxcas3dom3, D8); the "Data ulos" group of WP9b may move it.
 *   2026-10-31 -- The `schedules` section (how many schedules one owner keeps, and the shortest time
 *     between two runs) sits under limits (secaudit2026oct31w2 round 10).
 *   v3.9.0 -- 2026-10-29 -- The `file_store` section (where stored files keep their bytes, and whether a
 *     person may connect a storage of their own) sits under limits right after the quota section, the
 *     storage quota's neighbour (wish-tiedostot-azure-blob-storageen-tai-aws-s3-een-noden-yhteinen).
 *   v3.8.0 -- 2026-10-25 -- A secret the operator may replace (the API's `set_path`) shows whether it
 *     is set and a hidden field for a new value (TextField `unmanaged`, the key field's look); the change
 *     is sent on its set_path and never written out, in the list of changes or a refusal. The `usage`
 *     section sits under Node.
 *   v3.7.0 -- 2026-10-20 -- The `content_class` section (content classes: on or off, and the ffprobe and
 *     ffmpeg programs that read a video) sits under AI after the decision model: its steps that describe,
 *     sort and pick out fields call a model, and its sorting asks the decision model. It stays out of
 *     Identity, where `classification` (the sensitivity labels) is, because the two are different things.
 *   v3.6.0 -- 2026-10-14 -- The admin menu find opens a setting here: the `configFind` prop
 *     ({ q, n }) puts its words into the search; configLabel and configGroupLabel are exported for it.
 *   v3.5.1 -- 2026-10-11 -- The quota section sits under limits, beside the rate limits: the list
 *     named it `quotas`, its settings are `quota.*`, so it had been landing in Other (Jouni).
 *   v3.5.0 -- 2026-10-11 -- A refused save says which setting and why, where the operator is: on the
 *     setting's own line (the field marked, the reason under the description) and in the pinned row.
 *     It said "No valid changes applied" in a box at the top of the page, out of sight, and a save
 *     where the node took some settings and refused others said "Changes saved" for all of them.
 *     Reset says that the node runs with the removed value until it restarts, in its message and on
 *     the setting's line (the API's `restartPending`) (Jouni, 2026-10-11).
 *   v3.4.0 -- 2026-10-11 -- The range beside a number says what the node does with a larger value:
 *     "recommended 1-10000" when it accepts one, "allowed 1-100" when it refuses one (the API's
 *     `rangeKind`). It showed the bare range for both (Jouni, 2026-10-11).
 *   v3.3.3 -- 2026-10-11 -- A boolean's box says what a tick means ("Enabled") in both states; it
 *     said the current state, so an empty box beside "Disabled" read as "tick to disable". The
 *     cookie consent section sits under integrations: the list named it `cookie_consent`, its
 *     settings are `cookies.*`, so it had been landing in Other.
 *   v3.3.2 -- 2026-10-09 -- The `docsign` section (document signing and signature checks) sits under identity.
 *   v3.3.1 -- 2026-10-08 -- The `visibility` section (AI visibility switches) sits under integrations.
 *   v3.3.0 -- 2026-10-02 -- The question mark that explains a setting: a SettingLine gets `help` ('config.' + path) when the locale has explain.config.<path> (hasExplain), so far the fourteen config.* terms, ai.model_default_embed among them (components/HelpTip.js).
 *   v3.2.0 -- 2026-09-30 -- `?q=` in the address opens the page with that search, so a link names one
 *     setting (the header's new-version notice links to node.update_check).
 *   v3.1.0 -- 2026-09-29 -- A string setting with `choices` (the API names its fixed values) is a Select:
 *     each value in words (dashboard.cfgOpt_<path>_<value>, the raw value otherwise), the raw value
 *     stored; the read-only value and the old → new list use the same words.
 *   v3.0.4 -- 2026-09-29 -- The classification section sits under Identity, after Consent (TARGET-082).
 *   v3.0.3 -- 2026-09-28 -- An unset read-only value or an empty list shows "(empty)", not "null" or an empty box; an object's preview ends in "..." only when it was cut.
 *   v3.0.2 -- 2026-09-28 -- No escHtml() on text preact renders: preact escapes text and attributes
 *     itself, so a setting's value, range, the unsaved-changes list (key, old and new value) or the
 *     save message with a quote or an ampersand showed as &quot; / &amp;.
 *   v3.0.1 -- 2026-09-27 -- Each domain opens with its band across the column again (Section group),
 *     and the index is the rail's light tone, both as main drew them (Jouni).
 *   v3.0.0 -- 2026-09-27 -- Library components only: the page is a SettingsIndex (pinned search and
 *     filters, the index as the contents rail, the old → new list), each field a SettingLine with
 *     its source as a status Mark and its editor a Check, TextField or TextArea, the groups Section,
 *     the banners asides. The page writes no class.
 *   2026-09-13 -- Compose the shared aside role and its documented cuts.
 *   v2.3.0 -- 2026-09-13 -- Compose the configuration index rule from poster.css.
 *   v2.3.0 -- 2026-09-19 -- The `decide` group sits under AI, and SECTION_ACTIONS lets a section carry an
 *     action beside its fields: the decision model's key test is the first.
 *   v2.2.0 -- 2026-09-13 -- Compose domain and group headings with the shared B1 shape.
 *   v2.1.0 -- 2026-08-31 -- The save controls move into the pinned search row and the old→new
 *     list opens from a word there; the fixed bottom overlay that covered the content is gone.
 *   v2.0.0 -- 2026-08-31 -- The poster face: search over name/key/description, the only-changed
 *     filter, the description visible under the name, the chip-cloud contents replaced by a
 *     sticky left index, sections under ink rules. The pending bar is unchanged by design.
 *   v1.5.0 -- 2026-08-18 -- Sealed settings read as sealed (https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44mc35csxm).
 *   v1.4.0 -- 2026-08-16 -- A grouped table of contents, and a sticky pending-changes bar that
 *     names each change as old → new.
 *   v1.2.0 -- 2026-05-31 -- Inputs reflect pending[path] (edits no longer snap back).
 *   v1.1.0 -- 2026-05-31 -- Array-of-strings editor (one item per line).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { Badge, Empty, ExpandableHelp, ErrorBox } from './shared.js';
import { saveConfig, deleteConfig } from '/js/services/admin.js';
import { DecideKeyTest } from './decide-key-test.js';
import { DataOutStatus } from './config-data-out.js';
import { KeyRingStatus } from './config-key-ring.js';
import { OperatorServiceAccounts } from './config-operator-services.js';
import { SettingsIndex, SettingLine, ChangeList } from '/components/SettingsIndex.js';
import { Section } from '/components/Section.js';
import { Action, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Code } from '/components/Mark.js';
import { Tinted } from '/components/Figure.js';
import { Tabs } from '/components/Tabs.js';
import { Check } from '/components/Check.js';
import { TextField, TextArea } from '/components/TextField.js';
import { jsonListText, jsonListFromText } from './config-json-list.js';
import { Select } from '/components/Select.js';
import { SubHeading } from '/components/SubHeading.js';
import { DOMAINS, START_HERE, OTHER_PART, groupOfPath, domainOf, groupRank, partsOf } from './config-layout.js';

// Map config source to Badge type for visual distinction
const SOURCE_BADGE = {
  database: 'healthy',
  env: 'info',
  // The server's mode gave this default (node.mode): nobody set it.
  mode: 'info',
  file: 'private',
  consul: 'watch',
  default: 'idle',
  // Set by whoever runs this node. Deliberately not one of the four provenance colours: for a
  // sealed row, where the value came from is not the answer the operator is after.
  sealed: 'critical',
};

/**
 * A section that needs an action of its own beside its fields, rendered under them. The decision
 * model's key is the first: a key an operator cannot test is a key they find out about from users.
 * In a group shown in parts (config-layout.js GROUP_PARTS) the action stands under the part that
 * carries the section's name.
 */
const SECTION_ACTIONS = {
  decide: DecideKeyTest,
  data_out: DataOutStatus,
  node: KeyRingStatus,
  // The operator services' accounts and the operator's switch per account (config-operator-services.js).
  agents: OperatorServiceAccounts,
};

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

/** Translate a config path — try dashboard.cfg_<dotpath>, else the raw path's last segment. */
function label(path) {
  const key = 'dashboard.cfg_' + path.replace(/\./g, '_');
  const val = t(key);
  return val !== key ? val : path;
}
/** The description a person reads: translated where a translation exists, the schema's English otherwise. */
function descOf(path, entry) {
  return tr('dashboard.cfgDesc_' + path.replace(/\./g, '_'), entry.description || '');
}
/** Whether the locale has an explanation for the setting (explain.config.<path>), so its SettingLine gets the question mark. */
function hasExplain(path) {
  const key = 'explain.config.' + path + '.title';
  return t(key) !== key;
}
function groupLabel(g) {
  const key = 'dashboard.cfgGroup_' + g;
  const val = t(key);
  return val !== key ? val : g.charAt(0).toUpperCase() + g.slice(1).replace(/_/g, ' ');
}
export { label as configLabel, groupLabel as configGroupLabel };
function domainLabel(id) {
  return tr('dashboard.cfgDomain_' + id, id.charAt(0).toUpperCase() + id.slice(1));
}
/**
 * The sub-heading of one part of a group: dashboard.cfgPart_<group>_<part>, else the name of the
 * section the part is (dashboard.cfgGroup_<part>). The part of settings no part names says "Other".
 */
function partLabel(group, part) {
  if (part === OTHER_PART) return tr('dashboard.cfgPartOther', 'Other settings');
  return tr('dashboard.cfgPart_' + group + '_' + part, groupLabel(part));
}
/** Where the value came from, as a person reads it: default, changed on this node, environment… */
function sourceWord(src) {
  return tr('dashboard.cfgSrc_' + src, src);
}
/** One of a setting's fixed values as a person reads it: dashboard.cfgOpt_<path>_<value>, the raw value otherwise. */
function choiceLabel(path, value) {
  return tr('dashboard.cfgOpt_' + path.replace(/\./g, '_') + '_' + value, String(value));
}
/** Whether a schema entry is a pick from fixed values (the API's `choices`) rather than free text. */
const hasChoices = (e) => !!e && Array.isArray(e.choices) && e.choices.length > 0;

/** A value as a person reads it in the change list: a secret is never one of them (see the API). */
function shown(v) {
  if (v === '' || v === null || v === undefined) return tr('dashboard.cfgEmpty', '(empty)');
  if (typeof v === 'boolean') return v ? t('dashboard.enabled') : t('dashboard.disabled');
  const s = String(v);
  return s.length > 60 ? s.slice(0, 57) + '…' : s;
}
/** shown(), with a fixed value in its words rather than the raw value the API stores. */
function shownIn(path, e, v) {
  // A list of JSON objects in one line, never "[object Object]"; the edited text is shown as typed.
  if (e && e.json) return typeof v === 'string' ? shown(v.replace(/\s+/g, ' ')) : shown(JSON.stringify(v ?? []));
  return hasChoices(e) && typeof v === 'string' && v !== '' ? choiceLabel(path, v) : shown(v);
}

/** An object value in one line: the first 100 characters, with "..." only when something was cut. */
function jsonPreview(v) {
  const s = JSON.stringify(v) ?? '';
  return s.length > 100 ? s.substring(0, 100) + '...' : s;
}

/** The mark that a field is edited and not saved. */
const editedMark = (words) => html`<${Tinted} tone="warn">${words}<//>`;

/**
 * A number's range in words, by what the node does with a larger value (the API's `rangeKind`):
 * "recommended 1-10000" when it accepts one, "allowed 1-100" when it refuses one.
 */
function rangeWords(e) {
  if (e.rangeKind === 'recommended') return tr('dashboard.cfgRangeRecommended', 'recommended {range}').replace('{range}', e.range);
  if (e.rangeKind === 'limit') return tr('dashboard.cfgRangeLimit', 'allowed {range}').replace('{range}', e.range);
  return e.range;
}

/** The minimum a "min-max" range states (the node reads the same text: numericRangeOf), or null. */
function rangeMin(e) {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*-\s*-?\d+(?:\.\d+)?\s*$/.exec((e && e.range) || '');
  return m ? Number(m[1]) : null;
}

/**
 * Why the node did not save a value, in the page's language. A number names the bound it can have
 * missed: the minimum of a recommended range (it has no maximum), the whole range of a limit. The
 * node's own reason follows when it says more than "invalid value" (the database refused the write). A
 * setting can refuse a value inside its range (0 or at least 31): then the node's reason says which.
 */
function refusalWords(p, e, value, reason) {
  // A JSON list: the node's own sentence names the entry and the field, and the value is too long to repeat.
  if (e.json) return reason ? `${t('dashboard.cfgJsonRefused')} ${reason}` : t('dashboard.cfgJsonRefused');
  const v =typeof value === 'number' && Number.isNaN(value) ? shown('') : shownIn(p, e, value);
  const min = rangeMin(e);
  if (min !== null && e.rangeKind === 'recommended') {
    return tr('dashboard.cfgRefusedMin', 'Not saved: {value} is not accepted. The minimum is {min}.').replace('{value}', v).replace('{min}', min);
  }
  const inside = min !== null && value >= min && value <= Number(e.range.replace(/^.*-\s*/, ''));
  if (min !== null && e.rangeKind === 'limit' && !inside) {
    return tr('dashboard.cfgRefusedRange', 'Not saved: {value} is not accepted. The allowed range is {range}.').replace('{value}', v).replace('{range}', e.range);
  }
  // The page has said "not saved" already.
  const own = reason && !/^Invalid value for /.test(reason) ? ' ' + reason.replace(/^Not saved: (.)/, (_, c) => c.toUpperCase()) : '';
  return tr('dashboard.cfgRefusedOther', 'Not saved: {value} is not accepted.').replace('{value}', v) + own;
}

/** One field's editor, by its type; a field the node does not let this page change says why. */
function fieldEditor(p, e, val, editable, pending, onChange, bad) {
  const range = e.range ? html`<${Note} kind="meta" inline mono>${rangeWords(e)}<//>` : null;
  // A secret the operator may replace (the API's `set_path`): whether it is set, and a hidden field
  // for a new value. The value is never shown, before or after saving; an emptied field is no change.
  if (e.set_path && editable) {
    const state = e.value ? html`<${Badge} type="healthy" /> ${t('dashboard.yesLabel')}` : html`<${Badge} type="critical" /> ${t('dashboard.noLabel')}`;
    return html`${state} <${TextField} unmanaged ownForm size="medium" value=${pending[p] ?? ''} invalid=${bad}
      ariaLabel=${tr('dashboard.cfgSecretNew', '{name}: type a new value to replace it').replace('{name}', label(p))}
      placeholder=${tr('dashboard.cfgSecretPlaceholder', 'Type the new value')}
      onInput=${(v) => onChange(p, v === '' ? undefined : v)} />`;
  }
  if (!e.mutable) {
    if (typeof e.value === 'boolean') {
      return html`${e.value ? html`<${Badge} type="healthy" /> ${t('dashboard.yesLabel')}` : html`<${Badge} type="critical" /> ${t('dashboard.noLabel')}`}${e.sealed ? html` <${Note} kind="meta" inline>${t('dashboard.cfgSealed')}<//>` : null}`;
    }
    // An unset value or an empty list reads as the change list's "(empty)", never as the word "null"
    // or an empty box; a list reads as its items.
    const unset = e.value === null || e.value === undefined || e.value === '' || (Array.isArray(e.value) && e.value.length === 0);
    const shownValue = unset ? tr('dashboard.cfgEmpty', '(empty)') : Array.isArray(e.value) ? e.value.join(', ') : shownIn(p, e, String(e.value));
    return html`<${Code}>${shownValue}<//> <${Note} kind="meta" inline>${e.sealed ? t('dashboard.cfgSealed') : t('dashboard.readOnly')}<//>`;
  }
  if (e.type === 'boolean') {
    // The words say what a tick means and never change. They used to say the current state, so an
    // empty box beside "Disabled" read as "tick this to disable it" (Jouni, 2026-10-11).
    return html`<${Check} checked=${val} onChange=${(on) => onChange(p, on)} disabled=${!editable}>${t('dashboard.enabled')}<//>`;
  }
  if (e.type === 'integer') {
    return html`<${TextField} type="number" size="short" ariaLabel=${label(p)} value=${val} invalid=${bad} onInput=${(v) => onChange(p, parseInt(v))} disabled=${!editable} />${range}`;
  }
  if (e.type === 'float') {
    return html`<${TextField} type="number" size="short" step="0.01" ariaLabel=${label(p)} value=${val} invalid=${bad} onInput=${(v) => onChange(p, parseFloat(v))} disabled=${!editable} />${range}`;
  }
  if (e.type === 'string' && hasChoices(e)) {
    // The pick shows each value in words and stores the raw value. A stored value the list does not
    // name (set before the list existed) stays in the list and picked, so the select never shows the
    // first option as if it were the setting; an unset value shows "(empty)" until a pick.
    const current = val === null || val === undefined ? '' : String(val);
    const values = current && !e.choices.includes(current) ? [...e.choices, current] : e.choices;
    return html`<${Select} fit ariaLabel=${label(p)} value=${current} disabled=${!editable}
      placeholder=${current === '' ? tr('dashboard.cfgEmpty', '(empty)') : undefined} placeholderDisabled
      options=${values.map(v => [v, choiceLabel(p, v)])} onChange=${(v) => onChange(p, v)} />`;
  }
  if (e.type === 'string') {
    // noManager: a password manager took the text field before a secret for the sign-in name and
    // filled the operator's name into a setting (support.upstream_node_id, 2026-12-14).
    return html`<${TextField} noManager size="medium" ariaLabel=${label(p)} value=${val || ''} invalid=${bad} onInput=${(v) => onChange(p, v)} disabled=${!editable} />`;
  }
  if (e.type === 'object' && e.json) {
    // A list of JSON objects (the admin view's `json: true`): pretty-printed JSON, parsed on save
    // (./config-json-list.js). Never the one-per-line editor below, which turned an entry into
    // "[object Object]".
    return html`<${TextArea} code rows=${10} ariaLabel=${label(p)} disabled=${!editable} invalid=${bad}
        value=${pending[p] !== undefined ? pending[p] : jsonListText(e.value)}
        onInput=${(v) => onChange(p, v)} />
      <${Note} kind="meta">${t('dashboard.cfgJsonListHint')}<//>`;
  }
  if (e.type === 'object') {
    return Array.isArray(e.value)
      ? html`<${TextArea} code rows=${4} ariaLabel=${label(p)} disabled=${!editable}
          value=${pending[p] !== undefined ? pending[p] : e.value.join('\n')}
          onInput=${(v) => onChange(p, v)}
          placeholder=${t('dashboard.cfgOnePerLine')} />
        <${Note} kind="meta">${t('dashboard.cfgOnePerLine')}<//>`
      : html`<${Code}>${jsonPreview(e.value)}<//>`;
  }
  return html`<${Code}>${String(e.value)}<//>`;
}

export default function ConfigTab({ data, reload, configFind }) {
  // Hooks must run unconditionally before any early return (Rules of Hooks).
  const [pending, setPending] = useState({});
  const [result, setResult] = useState(null);
  const [saving, setSaving] = useState(false);
  // `?q=` opens the page already searched: a link to one setting (the new-version notice's
  // "Open the setting") lands on that setting rather than on the whole index.
  const [q, setQ] = useState(() => configFind?.q || new URLSearchParams(location.search).get('q') || '');
  // The admin menu find chose a setting (or "more on the page") while this page was already open:
  // its words go into the search, and the edits in progress stay.
  useEffect(() => { if (configFind) setQ(configFind.q); }, [configFind]);
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [showChanges, setShowChanges] = useState(false);
  // The settings the node did not save, path → why, in words. A refused setting stays unsaved and
  // marked on its own line and in the pinned row until it is edited again or the edit is cancelled.
  const [refused, setRefused] = useState({});

  const s = data.configSchema;
  if (!s || !s.schema) return html`<${Empty} text=${t('dashboard.configNotAvailable')} />`;

  const schema = s.schema;
  const editable = s.editable !== false;

  // "Changed" is what the source already says: anything not sitting on its default.
  const isChanged = (e) => !!e.source && e.source !== 'default';
  const changedTotal = Object.values(schema).filter(isChanged).length;

  // The search reads the three things a person might remember: the human name, the raw key,
  // and the description (translated or not). Everything is already in the browser.
  const needle = q.trim().toLowerCase();
  const matches = (path, entry) => {
    if (onlyChanged && !isChanged(entry)) return false;
    if (!needle) return true;
    return path.toLowerCase().includes(needle)
      || label(path).toLowerCase().includes(needle)
      || descOf(path, entry).toLowerCase().includes(needle)
      || (entry.description || '').toLowerCase().includes(needle);
  };

  // Group by the group the page shows a setting in (config-layout.js), then those groups by domain
  // for the index. A group's parts hold its settings in the page's order, not in the schema's.
  /** @type {Record<string, Array<{ path: string, entry: any }>>} */
  const groups = {};
  for (const path in schema) {
    if (!matches(path, schema[path])) continue;
    const group = groupOfPath(path);
    if (!groups[group]) groups[group] = [];
    groups[group].push({ path, entry: schema[path] });
  }
  const groupEntries = Object.entries(groups);
  /** @type {Map<string, Array<[string, Array<{ path: string, entry: any }>]>>} */
  const byDomain = new Map();
  for (const entry of groupEntries) {
    const d = domainOf(entry[0]);
    if (!byDomain.has(d)) byDomain.set(d, []);
    byDomain.get(d).push(entry);
  }
  // The groups under a heading stand in the order DOMAINS names them, not in the schema's.
  for (const list of byDomain.values()) list.sort((a, b) => groupRank(a[0]) - groupRank(b[0]));
  const domainOrder = [...DOMAINS.map(d => d.id), 'other'].filter(d => byDomain.has(d));

  function jumpTo(group) {
    const el = document.getElementById('cfg-' + group);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function onChange(path, value) {
    // `undefined` takes the edit back (a secret field emptied again).
    setPending(prev => {
      if (value !== undefined) return { ...prev, [path]: value };
      const next = { ...prev }; delete next[path]; return next;
    });
    setRefused(prev => { if (!(path in prev)) return prev; const next = { ...prev }; delete next[path]; return next; });
  }

  /** The path a change is sent on: a secret's `set_path`, every other setting its own. */
  const sendPath = (path) => (schema[path] && schema[path].set_path) || path;
  /** The page's path for a path the node answers with (a secret's `set_path` back to its row). */
  const rowOf = Object.fromEntries(Object.entries(schema).filter(([, e]) => e.set_path).map(([p, e]) => [e.set_path, p]));
  const rowPath = (path) => rowOf[path] || path;

  /** The node's refusals ([{ path, reason }]) as path → words, with the value that was sent. */
  function refusalsOf(errors, sent) {
    const out = {};
    for (const er of errors || []) {
      const p = er && typeof er.path === 'string' ? rowPath(er.path) : null;
      // A secret's refusal never repeats the value that was typed.
      if (p && schema[p]) out[p] = schema[p].set_path ? tr('dashboard.cfgRefusedSecret', 'Not saved: the new value is not accepted.') : refusalWords(p, schema[p], sent[p], er.reason);
    }
    return out;
  }

  async function save() {
    // A JSON list that does not parse is refused here, on its own line, and is not sent.
    const unparsed = {};
    const changes = Object.entries(pending).map(([path, value]) => {
      const entry = schema[path];
      if (entry && entry.json && typeof value === 'string') {
        const r = jsonListFromText(value);
        if (!r.ok) {
          unparsed[path] = r.error === 'not-a-list'
            ? t('dashboard.cfgJsonNotList')
            : r.at ? t('dashboard.cfgJsonInvalidAt', r.at) : t('dashboard.cfgJsonInvalid');
          return null;
        }
        return { path, value: r.value };
      }
      // Array-of-strings fields (e.g. agent.system_principles) are edited as
      // one item per line; split the raw text back into an array on save so it
      // matches what the API validator expects.
      if (entry && entry.type === 'object' && Array.isArray(entry.value) && typeof value === 'string') {
        return { path, value: value.split('\n').map(l => l.trim()).filter(Boolean) };
      }
      return { path, value };
    }).filter(Boolean);
    if (!changes.length) { setRefused(unparsed); return; }
    setSaving(true);
    const sent = Object.fromEntries(changes.map(c => [c.path, c.value]));
    try {
      // The node saves what it accepts and names what it refuses. A refused setting stays unsaved
      // here; it used to leave the list with the saved ones under "Changes saved".
      const r = await saveConfig(changes.map(c => ({ path: sendPath(c.path), value: c.value })));
      const saved = new Set((r.data.applied || []).map(a => rowPath(a.path)));
      setRefused({ ...refusalsOf(r.data.errors, sent), ...unparsed });
      setResult({ ok: true, msg: t('dashboard.savedChanges').replace('{count}', saved.size) });
      setPending(prev => Object.fromEntries(Object.entries(prev).filter(([p]) => !saved.has(p))));
      reload();
    } catch (err) {
      // Nothing was saved. When the node says which setting and why, each line says it and the
      // pinned row names them; the box at the top of the page is out of sight while editing.
      const named = { ...refusalsOf(err.response?.error?.details?.errors, sent), ...unparsed };
      setRefused(named);
      setResult(Object.keys(named).length > 0 ? null : { ok: false, msg: err.message });
    } finally {
      setSaving(false);
    }
  }

  async function resetConfig(path) {
    try {
      const r = await deleteConfig(sendPath(path));
      // Removing the saved value does not change the running one: the node keeps it until a restart.
      // A secret's message names no value.
      const words = schema[path] && schema[path].set_path
        ? tr('dashboard.cfgResetDoneRestartSecret', 'The value saved on this page for {name} is removed. This server uses the change after it restarts. After the restart the value comes from: {source}.')
        : tr('dashboard.cfgResetDoneRestart', 'The value saved here for {name} is removed. This server runs with {value} until it restarts. After the restart the value comes from: {source}.');
      setResult({ ok: true, msg: words
        .replace('{name}', label(path)).replace('{value}', shownIn(path, schema[path], schema[path] && schema[path].value))
        .replace('{source}', sourceWord((r.data && r.data.newSource) || 'default')) });
      reload();
    } catch (err) {
      setResult({ ok: false, msg: err.message });
    }
  }

  function cancel() {
    setPending({});
    setRefused({});
    setResult(null);
  }

  const pendingKeys = Object.keys(pending);
  const editedIn = (items) => items.filter(({ path }) => path in pending).length;
  const refusedKeys = Object.keys(refused).filter(p => p in pending);
  const refusedNames = refusedKeys.slice(0, 3).map(label).join(', ') + (refusedKeys.length > 3 ? ', …' : '');

  // The pinned row's unsaved status: what the node refused (the row stays in sight wherever the
  // operator is editing), the count, save, cancel, and the word that opens the list.
  const status = editable && pendingKeys.length > 0 ? html`
    ${refusedKeys.length > 0 && html`<${Tinted} tone="danger" strong>${tr('dashboard.cfgRefusedPinned', 'Not saved: {names}').replace('{names}', refusedNames)}<//>`}
    <${Tinted} tone="notice" strong>${tr('dashboard.cfgUnsaved', '{n} unsaved change(s)').replace('{n}', pendingKeys.length)}<//>
    <${Loud} control onClick=${save} disabled=${saving}>${t('dashboard.saveChanges')}<//>
    <${Action} small onClick=${cancel} disabled=${saving}>${t('dashboard.cancelLabel')}<//>
    <${Action} small soft expanded=${showChanges} onClick=${() => setShowChanges(!showChanges)}>
      ${showChanges ? tr('dashboard.cfgHideChanges', 'Hide the changes') : tr('dashboard.cfgShowChanges', 'Show the changes')}
    <//>` : null;

  const before = html`
    ${editable && showChanges && pendingKeys.length > 0 && html`<${ChangeList} items=${pendingKeys.map(p => ({
      key: p, code: p, was: shownIn(p, schema[p], schema[p] && schema[p].value),
      // A secret's new value is never written out, not even in the list of changes.
      now: schema[p] && schema[p].set_path ? tr('dashboard.cfgSecretNewShown', '(a new value)') : shownIn(p, schema[p], pending[p]),
    }))} />`}

    ${!editable && html`
      <${Note} kind="aside" size="small">
        ${t('dashboard.cfgReadOnlyBanner')}
        <${ExpandableHelp} title=${t('dashboard.cfgReadOnlyHelpTitle')}>
          ${t('dashboard.cfgReadOnlyHelpDetail')}
        <//>
      <//>`}

    ${s.sealed && s.sealed.length > 0 && html`<${Note} kind="aside" size="small">${t('dashboard.cfgSealedBanner')}<//>`}

    ${result && (result.ok
      ? html`<${Note} kind="message">${result.msg}<//>`
      : html`<${ErrorBox} message=${result.msg} />`)}`;

  const indexItem = (g, items) => ({
    key: g,
    label: html`${groupLabel(g)}${editedIn(items) > 0 ? html` ${editedMark('●')}` : null}`,
    count: items.length,
    onClick: () => jumpTo(g),
  });
  // The groups an operator sets first stand at the top of the index while the whole page is shown;
  // a search or the only-changed filter shows what it found and nothing else.
  const startItems = needle || onlyChanged ? [] : START_HERE.filter(g => groups[g]).map(g => ({ ...indexItem(g, groups[g]), key: 'start-' + g }));
  const index = [
    ...(startItems.length > 0 ? [{ key: 'start', label: tr('dashboard.cfgStartHere', 'Start here'), items: startItems }] : []),
    ...domainOrder.map(domain => ({
      key: domain,
      label: domainLabel(domain),
      items: byDomain.get(domain).map(([g, items]) => indexItem(g, items)),
    })),
  ];

  return html`
    <${SettingsIndex}
      search=${{ value: q, onInput: setQ, placeholder: tr('dashboard.cfgSearch', 'Search settings…') }}
      filters=${html`<${Tabs} value=${onlyChanged} onSelect=${setOnlyChanged} items=${[
        { value: true, label: tr('dashboard.cfgOnlyChanged', 'Only changed ({n})').replace('{n}', changedTotal) },
        { value: false, label: tr('dashboard.cfgAll', 'All') },
      ]} />`}
      status=${status}
      before=${before}
      index=${index}
      indexLabel=${tr('dashboard.cfgToc', 'Sections')}
      empty=${tr('dashboard.cfgNoMatches', 'No setting matches.')}>
      ${domainOrder.map((domain, di) => html`
        <${Section} group key=${domain} first=${di === 0} title=${domainLabel(domain)}>
          ${byDomain.get(domain).map(([g, items]) => {
            const helpKey = 'dashboard.cfgHelp_' + g;
            const helpText = t(helpKey);
            const hasHelp = helpText !== helpKey;
            const editedHere = editedIn(items);
            const changedHere = items.filter(({ entry }) => isChanged(entry)).length;
            return html`
              <${Section} key=${g} id=${'cfg-' + g} title=${groupLabel(g)}
                count=${html`${(items.length === 1 ? tr('dashboard.cfgSecCountOne', '{n} setting') : tr('dashboard.cfgSecCount', '{n} settings')).replace('{n}', items.length)}${changedHere ? ' · ' + tr('dashboard.cfgSecChanged', '{n} changed').replace('{n}', changedHere) : ''}${editedHere > 0 ? html` ${editedMark(`● ${editedHere}`)}` : ''}`}>
                ${hasHelp && html`<${ExpandableHelp} title=${t('dashboard.cfgHelpTitle')}>${helpText}<//>`}
                ${partsOf(g, items).map((part) => {
                  // A part that is a section carries that section's help and action; the group's own
                  // part has the group's help above it already.
                  const partHelpKey = 'dashboard.cfgHelp_' + part.id;
                  const partHelp = !part.own && t(partHelpKey) !== partHelpKey ? t(partHelpKey) : null;
                  const SectionAction = SECTION_ACTIONS[part.id];
                  return html`
                ${!part.own && html`<${SubHeading} rule id=${'cfg-' + g + '-' + part.id}>${partLabel(g, part.id)}<//>`}
                ${partHelp && html`<${ExpandableHelp} title=${t('dashboard.cfgHelpTitle')}>${partHelp}<//>`}
                ${part.items.map(({ path: p, entry: e }) => {
                  const edited = p in pending;
                  const val = edited ? pending[p] : e.value;
                  return html`<${SettingLine} key=${p} id=${'cfgf-' + p.replace(/\./g, '-')}
                    name=${label(p)} help=${hasExplain(p) ? 'config.' + p : undefined} flag=${edited ? '●' : null} flagTitle=${tr('dashboard.cfgEdited', 'Edited, not saved')}
                    code=${p} desc=${descOf(p, e)}
                    note=${(p in refused && edited) || e.restartPending ? html`${p in refused && edited ? html`<${Note} kind="message" error>${refused[p]}<//>` : null}${e.restartPending
                      ? html`<${Tinted} tone="warn" strong>${e.set_path
                        ? tr('dashboard.cfgRestartPendingSecret', 'This server uses the change after it restarts.')
                        : tr('dashboard.cfgRestartPending', 'This server runs with {value} until it restarts.').replace('{value}', shownIn(p, e, e.value))}<//>` : null}` : null}
                    source=${e.source && html`<${Badge} type=${SOURCE_BADGE[e.source] || 'idle'} label=${sourceWord(e.source)} />`}
                    editor=${fieldEditor(p, e, val, editable, pending, onChange, p in refused && edited)}
                    end=${e.canReset && editable && (e.mutable || e.set_path) ? html`<${Action} small onClick=${() => resetConfig(p)}>${t('dashboard.cfgReset')}<//>` : null} />`;
                })}
                ${SectionAction && html`<${SectionAction} />`}`;
                })}
              <//>`;
          })}
        <//>`)}
    <//>
  `;
}
