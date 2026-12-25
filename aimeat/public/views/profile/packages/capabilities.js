/**
 * @file public/views/profile/packages/capabilities.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a package can do and where it comes from, as Facts rows: before an install in Get
 *   apps (appcat/get-page.js InstallDialog), and before the operator puts a version on sale
 *   (admin/packages-tab.sale.js). The lists are the node's (services/packages/install/
 *   package-capabilities.ts): an install's dry run answers them as objects, a sale's review as the
 *   plain strings the review records, and capsFromItems reads those back into the same shape, so both
 *   pages say the same thing in the same words. Data for Facts only; writes no class.
 * @structure capsFromItems(items) · previewOf(answer) · capabilityRows(caps) · permissionLines(caps) ·
 *   sourceRow(source) · sourceHost(upstream) · sourceWords(upstream)
 * @usage <${Facts} rows=${[sourceRow(p.source), ...capabilityRows(p.caps)]} />
 * @version-history
 *   v1.1.0 — 2026-12-26 — What an extension keeps about the person and reads of theirs (person-data).
 *   v1.0.0 — 2026-12-23 — Initial (wish-paketin-myynnin-ruudut-asennuksen-esikatselu-myynti-ja-katse).
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { areaLine } from '/js/consent-vocab.js';
import { cronWords } from '/views/profile/scheduler/cron-words.js';
import { x, isSystem } from './frame.js';

const html = htm.bind(h);
const lines = (items) => html`${items.map((s, i) => html`<div key=${i}>${s}</div>`)}`;
const unique = (list) => [...new Set(list)];

/* The kinds of item an extension has (package-capabilities.ts packageCapabilities). A component id may
 * hold colons itself ("name::author/part"), so the kind is found by its name, not by position. */
const EXTENSION_ITEM = /^extension:(.+?):(network-host-field|network-host|network|ai-host|ai|email|payments|workspace-read|workspace-write|workspace-rows|workspace-structure|action|secret|schedule|person-data)(?::(.*))?$/;
const APP_ITEM = /^app:(.+?):(scope|tool):(.*)$/;

/** The plain strings of a capability list, read into the objects an install's dry run answers. */
export function capsFromItems(items) {
  const extensions = new Map();
  const apps = new Map();
  const ext = (id) => {
    if (!extensions.has(id)) extensions.set(id, { component: id, name: id, network: false, ai: false, email: false, payments: false, workspace: {}, network_hosts: [], network_host_fields: [], secrets: [], schedules: [], person_data: [] });
    return extensions.get(id);
  };
  const app = (id) => {
    if (!apps.has(id)) apps.set(id, { component: id, name: id.split('/').pop(), scopes: [] });
    return apps.get(id);
  };
  for (const item of items ?? []) {
    const e = EXTENSION_ITEM.exec(item);
    if (e) {
      const [, id, kind, value] = e;
      const one = ext(id);
      if (kind === 'network-host') one.network_hosts.push(value);
      else if (kind === 'network-host-field') one.network_host_fields.push({ field: value });
      else if (kind === 'secret') one.secrets.push(value);
      else if (kind === 'schedule') one.schedules.push(value);
      else if (kind === 'person-data') one.person_data.push({ kind: value.split(':')[0] });
      else if (kind.startsWith('workspace-')) one.workspace[kind.slice('workspace-'.length)] = true;
      else if (kind in one) one[kind] = true;
      continue;
    }
    if (item.startsWith('extension:')) { ext(item.slice('extension:'.length)); continue; }
    const a = APP_ITEM.exec(item);
    if (a) { if (a[2] === 'scope') app(a[1]).scopes.push(a[3]); continue; }
    if (item.startsWith('app:')) app(item.slice('app:'.length));
  }
  return { extensions: [...extensions.values()], apps: [...apps.values()] };
}

const joined = (list) => ({ extensions: list.flatMap((c) => c?.extensions ?? []), apps: list.flatMap((c) => c?.apps ?? []) });

/** The packages an install brings with it, at every level of a dry run's `dependencies`. */
const flat = (deps) => (deps ?? []).flatMap((d) => [d, ...flat(d.dependencies)]);

/**
 * A dry run's answer as what the dialog shows: the source, everything the package, a set's packages and
 * the packages it brings with it can do, and by name those the answer says nothing about.
 */
export function previewOf(answer) {
  const deps = flat(answer?.dependencies).filter((d) => d.installs);
  const inSet = (answer?.packages ?? []).filter((p) => p.result !== 'present');
  const all = [...deps, ...inSet];
  return {
    source: answer?.source ?? null,
    version: answer?.set ? null : answer?.version ?? null,
    caps: joined([answer?.capabilities, ...all.map((d) => d.capabilities)]),
    unread: unique(all.filter((d) => !d.capabilities).map((d) => String(d.group_id).split('::')[0])),
    // What is on another server still: the caller fetches these and asks again (get-state.js).
    toPull: unique(deps.filter((d) => d.pulls).map((d) => d.group_id)),
  };
}

/** Where the extensions may connect: any address when one of them names none, else the named ones. */
function internetLine(extensions) {
  const net = extensions.filter((e) => e.network || e.network_hosts?.length || e.network_host_fields?.length);
  if (!net.length) return null;
  if (net.some((e) => !e.network_hosts?.length && !e.network_host_fields?.length)) return x('cap.netAny');
  const hosts = unique(net.flatMap((e) => e.network_hosts ?? []));
  return [
    hosts.length ? x('cap.netHosts', { hosts: hosts.join(', ') }) : '',
    net.some((e) => e.network_host_fields?.length) ? x('cap.netOwn') : '',
  ].filter(Boolean).join(' · ');
}

function workspaceLine(extensions) {
  const may = (k) => extensions.some((e) => e.workspace?.[k]);
  if (may('write') || may('structure')) return x('cap.wsWrite');
  if (may('rows')) return x('cap.wsRows');
  return may('read') ? x('cap.wsRead') : null;
}

/** What the package's code may do on the server, one line each, and what runs by itself. */
export function capabilityRows(caps) {
  const exts = caps?.extensions ?? [];
  if (!exts.length) return [{ k: x('cap.codeK'), v: x('cap.codeNone') }];
  const secrets = unique(exts.flatMap((e) => e.secrets ?? []));
  const can = [
    internetLine(exts),
    exts.some((e) => e.ai) && x('cap.ai'),
    exts.some((e) => e.email) && x('cap.email'),
    exts.some((e) => e.payments) && x('cap.payments'),
    workspaceLine(exts),
    exts.some((e) => e.person_data?.some((a) => a.kind === 'space')) && x('cap.personSpace'),
    exts.some((e) => e.person_data?.some((a) => a.kind !== 'space')) && x('cap.personReads'),
    secrets.length && x('cap.secrets', { list: secrets.join(', ') }),
  ].filter(Boolean);
  // A schedule is `action@cron`; two actions at one time are one line.
  const times = unique(exts.flatMap((e) => e.schedules ?? []).map((s) => cronWords(s.slice(s.indexOf('@') + 1))));
  return [
    { k: x('cap.codeK'), v: can.length ? lines(can) : x('cap.codeOwnData'), sub: can.length ? x('cap.codeSub') : undefined },
    times.length && { k: x('sheetRunsK'), v: lines(times), sub: x('sheetRunsSub') },
  ].filter(Boolean);
}

/** What each app asks for, one line per app; an app that asks for nothing is left out. */
export function permissionLines(caps) {
  const asking = (caps?.apps ?? []).filter((a) => a.scopes?.length);
  return asking.length ? lines(asking.map((a) => `${a.name}: ${areaLine(a.scopes, t)}`)) : null;
}

/** The server a copy was fetched from, by its web address; its id when it gave none. */
export function sourceHost(upstream) {
  // Read with a pattern: URL.canParse is newer than Safari 15.4. A user name before @ is no part of the host.
  return /^https?:\/\/(?:[^/?#]*@)?([^/?#@]+)/i.exec(upstream?.url ?? '')?.[1] || upstream?.node || '';
}

/** Whether the signature of the server a copy came from was checked, in words. */
export const sourceWords = (upstream) => x(upstream.verified || upstream.verifiedAt ? 'cap.signed' : 'cap.unsigned');

/** Who published the package and which server it came from (package-approvals.ts packageSourceOf). */
export function sourceRow(source) {
  if (!source) return null;
  const up = source.upstream;
  if (!up && isSystem(source.author)) return { k: x('cap.byK'), v: x('cap.system') };
  const name = String(source.author || '').split('@')[0];
  return up
    ? { k: x('cap.byK'), v: `${name} · ${x('cap.fromHost', { host: sourceHost(up) })}`, sub: sourceWords(up) }
    : { k: x('cap.byK'), v: name, sub: x('cap.here') };
}
