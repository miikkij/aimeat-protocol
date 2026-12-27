/**
 * @file scripts/lib/fake-node-list-answers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sandbox's stand-in for the model of a scheduled `ai` job that reads a list of the
 *   node (`input_sources`, src/services/schedule/source-ids.ts): the late invoices with a reminder
 *   drafted for each, and what waits for the person in their teams. The completion stand-in
 *   (fake-mail-server.ts) asks this file, so the ideas of the Agents page give a result that can be
 *   looked at with no paid key.
 *
 *   NOTHING HERE UNDERSTANDS THE INSTRUCTIONS. It reads the rows out of the prompt and writes them in a
 *   fixed form, in Finnish, Spanish or English by the first words of the idea's own instructions. An
 *   instruction the person changed changes nothing here.
 * @structure nodeListAnswer(prompt)
 * @usage const content = nodeListAnswer(promptText(body)); if (content !== null) …
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
type Lang = 'fi' | 'es' | 'en';
interface LateRow { number: string; customer: string; total: string; currency: string; due: string; days_late: number; reference?: string }
interface WaitRow { team: string; kind: string; title?: string; needs?: string; detail?: string; from?: string }

/** The rows after `--- INPUT: <id> ---`, or null when the prompt has no such list. */
function rowsOf<T>(prompt: string, id: string): T[] | null {
  const mark = `--- INPUT: ${id} ---`;
  const at = prompt.indexOf(mark);
  if (at < 0) return null;
  const text = prompt.slice(at + mark.length);
  const from = text.indexOf('[');
  const to = text.indexOf('\n]');
  if (from < 0 || to < from) return [];
  try { return JSON.parse(text.slice(from, to + 2)) as T[]; } catch { return []; }
}

const langOf = (prompt: string): Lang => (/\bListassa\b/.test(prompt) ? 'fi' : /\bLa lista\b/.test(prompt) ? 'es' : 'en');

const LATE: Record<Lang, { none: string; head: (n: number, sum: string) => string; draft: (r: LateRow) => string }> = {
  fi: {
    none: 'Yksikään lasku ei ole myöhässä.',
    head: (n, sum) => `Myöhässä on ${n} ${n === 1 ? 'lasku' : 'laskua'}, yhteensä ${sum}.`,
    draft: (r) => `### ${r.customer}\n\nHei,\n\nlaskumme ${r.number} (${r.total} ${r.currency}) erääntyi ${r.due}, emmekä ole vielä saaneet maksua.${r.reference ? ` Viitenumero on ${r.reference}.` : ''} Jos olet jo maksanut laskun, tästä viestistä ei tarvitse välittää.`,
  },
  es: {
    none: 'Ninguna factura está vencida.',
    head: (n, sum) => `Hay ${n} ${n === 1 ? 'factura vencida' : 'facturas vencidas'}, en total ${sum}.`,
    draft: (r) => `### ${r.customer}\n\nHola:\n\nNuestra factura ${r.number} (${r.total} ${r.currency}) venció el ${r.due} y todavía no hemos recibido el pago.${r.reference ? ` La referencia es ${r.reference}.` : ''} Si ya la has pagado, no hagas caso de este mensaje.`,
  },
  en: {
    none: 'No invoice is late.',
    head: (n, sum) => `${n} ${n === 1 ? 'invoice is' : 'invoices are'} late, ${sum} in all.`,
    draft: (r) => `### ${r.customer}\n\nHello,\n\nOur invoice ${r.number} (${r.total} ${r.currency}) was due on ${r.due}, and we have not received the payment yet.${r.reference ? ` The reference number is ${r.reference}.` : ''} If you have already paid it, please ignore this message.`,
  },
};

const WAIT: Record<Lang, { none: string; head: (n: number, teams: string) => string }> = {
  fi: { none: 'Tiimeissäsi ei odota sinua mitään.', head: (n, teams) => `Sinua odottaa ${n} ${n === 1 ? 'asia' : 'asiaa'}: ${teams}.` },
  es: { none: 'No te espera nada en tus equipos.', head: (n, teams) => `Te ${n === 1 ? 'espera 1 asunto' : `esperan ${n} asuntos`}: ${teams}.` },
  en: { none: 'Nothing waits for you in your teams.', head: (n, teams) => `${n} ${n === 1 ? 'thing waits' : 'things wait'} for you: ${teams}.` },
};

/** The answer to a prompt that carries a list of the node, or null for any other prompt. */
export function nodeListAnswer(prompt: string): string | null {
  const lang = langOf(prompt);
  const late = rowsOf<LateRow>(prompt, 'late_invoices');
  if (late) {
    if (!late.length) return LATE[lang].none;
    const sums = new Map<string, number>();
    for (const r of late) sums.set(r.currency, (sums.get(r.currency) ?? 0) + Number(r.total));
    const sum = [...sums].map(([c, s]) => `${s.toFixed(2)} ${c}`).join(' + ');
    return [LATE[lang].head(late.length, sum), ...late.map((r) => LATE[lang].draft(r))].join('\n\n');
  }
  const waits = rowsOf<WaitRow>(prompt, 'team_waiting');
  if (!waits) return null;
  if (!waits.length) return WAIT[lang].none;
  const teams = [...new Set(waits.map((r) => r.team))];
  return [WAIT[lang].head(waits.length, teams.join(', ')), ...teams.map((team) => `### ${team}\n\n${waits.filter((r) => r.team === team)
    .map((r) => `- ${r.title ?? r.needs ?? r.kind}${r.from ? ` (${r.from})` : ''}`).join('\n')}`)].join('\n\n');
}
