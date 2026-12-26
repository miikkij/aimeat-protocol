/**
 * @file src/services/compliance/internal/report-mail-text.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words of the e-mailed compliance report, in the reader's language: the summary in
 *   the mail, and the whole report as an Excel workbook.
 *
 *   THE SUMMARY NAMES NO ACCOUNT AND NO APP. It says how many things are open, how that changed since
 *   the previous report to the same address, which kinds they are, and how many apps wait for their
 *   makers. The workbook names them, so it goes only to an address the operator chose it for.
 *
 *   THE KINDS ARE THE PAGE'S OWN WORDS (admin.compliance.paper.gapKind, admin.compliance.records.kind),
 *   so the mail and the page call one thing by one name. A kind with a deadline in law comes first,
 *   then the biggest.
 * @structure ReportMailInput · kindWords() · composeReportMail() · composeReportWorkbook()
 * @usage const mail = composeReportMail(report, { lang: 'fi', every: 'week', full: false, previous: 12, … });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (the compliance report by e-mail).
 */
import { createT, type Locale } from '../../../i18n.js';
import { escapeHtml as esc } from '../../../utils/html-escape.js';
import { renderXlsx, type XlsxCell, type XlsxSheet } from '../../../utils/xlsx.js';
import { wrapHtml } from '../../email/templates.js';
import { gapApps } from './open-items.js';
import { formatForPerson } from '../../display-prefs.js';
import type { ComplianceReport } from '../report.js';

export type ReportMailEvery = 'week' | 'month';

export interface ReportMailInput {
  lang: Locale;
  every: ReportMailEvery;
  /** The whole report goes along as a workbook. */
  full: boolean;
  /** The open items of the previous report to this address, or null when this is its first one. */
  previous: number | null;
  /** A test mail the operator asked for: it says so, and it compares with nothing. */
  test?: boolean;
  nodeId: string;
  /** The Compliance page. */
  pageUrl: string;
  /** Where the reader stops the mails. */
  stopUrl: string;
}

/** How many kinds the mail lists; the page has the rest. */
export const KINDS_SHOWN = 5;

/** The kinds a law puts a time limit on, the shortest first. They lead the list whatever their number. */
const WITH_DEADLINE = [
  'breach-notification-overdue', 'breach-risk-unassessed', 'breach-subjects-not-notified', 'breach-hipaa-overdue',
  'request-overdue', 'dpia-needs-prior-consultation',
];

const M = (key: string): string => `complianceMail.${key}`;

/** A locale text, or null when no language has the key. */
function textOr(lang: Locale, key: string): string | null {
  const said = createT(lang)(key);
  return said === key ? null : said;
}

/** One kind of open item in the reader's language, as the Compliance page names it. */
export function kindWords(kind: string, lang: Locale): string {
  return textOr(lang, M(`kind.${kind}`))
    ?? textOr(lang, `admin.compliance.paper.gapKind.${kind}`)
    ?? textOr(lang, `admin.compliance.records.kind.${kind}`)
    ?? kind;
}

/** The kinds in the order a person should take them. */
function orderedKinds(report: ComplianceReport): Array<{ kind: string; count: number; deadline: boolean }> {
  const rank = (kind: string): number => { const at = WITH_DEADLINE.indexOf(kind); return at < 0 ? WITH_DEADLINE.length : at; };
  return (report.open_items?.kinds ?? [])
    .map(k => ({ ...k, deadline: WITH_DEADLINE.includes(k.kind) }))
    .sort((a, b) => rank(a.kind) - rank(b.kind) || b.count - a.count);
}

const dayIn = (iso: string, lang: Locale): string =>
  formatForPerson({ locale: lang, region: lang, timezone: null }, iso, { dateStyle: 'long' });

/** `one` for 1, `many` for the rest, `none` for 0 when the text has one. */
const countKey = (base: string, n: number): string => M(`${base}.${n === 0 ? 'none' : n === 1 ? 'one' : 'many'}`);

export function composeReportMail(report: ComplianceReport, o: ReportMailInput): { subject: string; html: string; text: string } {
  const t = createT(o.lang);
  const open = report.open_items?.total ?? 0;
  const waiting = report.open_items?.waiting_on_makers.total ?? 0;
  const headline = t(countKey('open', open), { count: open });
  const plainSubject = t(M('subject'), { node: o.nodeId, open: headline });
  const subject = o.test ? t(M('testSubject'), { subject: plainSubject }) : plainSubject;
  const lead = t(M('lead'), { node: o.nodeId, date: dayIn(report.scope.generated_at, o.lang) });
  const diff = o.previous === null ? null : open - o.previous;
  const change = o.test ? t(M('change.test'))
    : diff === null ? t(M('change.first'))
      : diff === 0 ? t(M('change.same'))
        : t(M(diff < 0 ? 'change.fewer' : 'change.more'), { count: Math.abs(diff) });
  const kinds = orderedKinds(report);
  const shown = kinds.slice(0, KINDS_SHOWN);
  const rows = shown.map(k => ({ words: kindWords(k.kind, o.lang) + (k.deadline ? ` (${t(M('deadline'))})` : ''), count: String(k.count) }));
  const rest = kinds.length - shown.length;
  const listNote = [
    rest > 0 ? t(countKey('moreKinds', rest), { count: rest }) : '',
    kinds.length > 1 ? t(M('onceNote')) : '',
  ].filter(Boolean).join(' ');
  const waitingLine = waiting > 0 ? t(countKey('waiting', waiting), { count: waiting }) : '';
  const attached = o.full ? t(M('attached')) : '';
  const button = t(M('button'));
  const why = t(M(`why.${o.every}`), { node: o.nodeId });
  const stop = t(M('stop'));

  const html = wrapHtml(esc(headline), `
    <p>${esc(lead)}</p>
    <p><strong>${esc(change)}</strong></p>
    ${rows.length ? `<p style="margin-bottom:4px;">${esc(t(M('kindsTitle')))}</p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:0 0 12px;">${rows.map(r => `<tr><td style="padding:6px 12px 6px 0;border-bottom:1px solid #eee;color:#555;font-size:15px;">${esc(r.words)}</td><td style="padding:6px 0;border-bottom:1px solid #eee;color:#333;font-size:15px;font-weight:600;text-align:right;">${esc(r.count)}</td></tr>`).join('')}</table>` : ''}
    ${listNote ? `<p style="color:#777;font-size:13px;">${esc(listNote)}</p>` : ''}
    ${waitingLine ? `<p>${esc(waitingLine)}</p>` : ''}
    ${attached ? `<p>${esc(attached)}</p>` : ''}
    <p style="text-align: center;"><a href="${esc(o.pageUrl)}" class="btn">${esc(button)}</a></p>
    <p class="url-fallback">${esc(o.pageUrl)}</p>
    <p style="color:#777;font-size:12px;">${esc(why)} <a href="${esc(o.stopUrl)}" style="color:#777;">${esc(stop)}</a></p>
  `, o.lang, { footer: '' });
  const text = [
    headline, '', lead, change, '',
    ...(rows.length ? [t(M('kindsTitle')), ...rows.map(r => `- ${r.words}: ${r.count}`), ''] : []),
    ...(listNote ? [listNote, ''] : []),
    ...(waitingLine ? [waitingLine, ''] : []),
    ...(attached ? [attached, ''] : []),
    `${button}: ${o.pageUrl}`, '', why, `${stop}: ${o.stopUrl}`,
  ].join('\n');
  return { subject, html, text };
}

/** A page text with its `{name}` places filled: the page's own strings use single braces. */
const fill = (s: string, vars: Record<string, string | number | undefined>): string =>
  s.replace(/\{(\w+)\}/g, (whole, name: string) => (vars[name] === undefined ? whole : String(vars[name])));

/** Where a gap is: the app, the shared place, or the node itself. */
function placeOf(gap: { evidence?: Record<string, unknown> }, nodeId: string): string {
  const apps = gapApps({ kind: '', evidence: gap.evidence });
  if (apps.length) return apps.join(', ');
  const ev = gap.evidence ?? {};
  if (ev.scope === 'organism') return String(ev.organism_name ?? ev.organism ?? ev.organism_id ?? '');
  return nodeId;
}

/** The whole report as a workbook: the figures, every open item, the AI uses, the AI Act rows and the limits. */
export function composeReportWorkbook(report: ComplianceReport, lang: Locale): Promise<Buffer> {
  const t = createT(lang);
  const W = (key: string): string => t(M(`sheet.${key}`));
  const bold = (text: string): XlsxCell => ({ text, bold: true });
  const open = report.open_items;
  const makers = new Set(open?.waiting_on_makers.apps ?? []);
  const nodeId = report.scope.node_id;
  const stamp = (iso: string): string => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

  const summary: XlsxCell[][] = [
    [bold(W('title'))], [],
    [W('node'), nodeId],
    [W('made'), stamp(report.scope.generated_at)],
    [W('period'), `${report.scope.period.from.slice(0, 10)} - ${report.scope.period.to.slice(0, 10)}`],
    [W('open'), String(open?.total ?? 0)],
    [W('openApps'), String(open?.apps ?? 0)],
    [W('waiting'), String(open?.waiting_on_makers.total ?? 0)],
    [W('uses'), String(report.register.usecases.length)],
    ...(report.processing ? [[W('registers'), String(report.processing.registers.total)]] : []),
    [], [bold(W('kind')), bold(W('count'))],
    ...orderedKinds(report).map(k => [kindWords(k.kind, lang), String(k.count)]),
  ];
  const gaps = [...report.gaps, ...(report.processing?.gaps ?? [])];
  const items: XlsxCell[][] = [
    [bold(W('kind')), bold(W('place')), bold(W('waitsFor')), bold(W('detail'))],
    ...gaps.map((g) => {
      const apps = gapApps(g);
      const theirs = apps.length > 0 && apps.every(a => makers.has(a));
      return [kindWords(g.kind, lang), placeOf(g, nodeId), W(theirs ? 'maker' : 'operator'), g.detail];
    }),
  ];
  const uses: XlsxCell[][] = [
    [bold(W('use')), bold(W('class')), bold(W('purpose')), bold(W('models')), bold(W('apps'))],
    ...report.register.usecases.map(u => [
      u.title || u.id, textOr(lang, `admin.compliance.class.${u.risk.class ?? 'unclassified'}`) ?? String(u.risk.class ?? ''),
      u.purpose ?? '', (u.models ?? []).join(', '), (u.apps ?? []).join(', '),
    ]),
  ];
  const act: XlsxCell[][] = [
    [bold(W('duty')), bold(W('article')), bold(W('state')), bold(W('evidence')), bold(W('gap'))],
    ...(report.ai_act?.rows ?? []).map(r => [
      textOr(lang, `aiAct.ob.${r.code}.title`) ?? r.code, r.ref.article, textOr(lang, `aiAct.state.${r.status}`) ?? r.status, r.text, r.gap ?? '',
    ]),
  ];
  const limits: XlsxCell[][] = [
    [bold(W('limitsTitle'))],
    ...report.not_covered.map(l => [fill(textOr(lang, `admin.compliance.limit.${l.code}`) ?? l.text, { days: l.days, n: l.count })]),
  ];
  const sheets: XlsxSheet[] = [
    { name: W('tabSummary'), widths: [56, 60], rows: summary },
    { name: W('tabOpen'), widths: [44, 44, 24, 90], rows: items },
    { name: W('tabUses'), widths: [44, 18, 70, 40, 50], rows: uses },
    { name: W('tabAct'), widths: [34, 14, 20, 80, 80], rows: act },
    { name: W('tabLimits'), widths: [120], rows: limits },
  ];
  return renderXlsx(sheets);
}
