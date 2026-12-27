/**
 * @file src/services/ai-functions/internal/guard.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The checked path for outside content (spec doc-mxjp18xajruw section 16). A function
 *   that declares `externalContent` (it reads mail, web pages, uploaded files) has its input read by
 *   the content check before any model call: the node's own rules for content risk
 *   (services/content-record/risk-rules.ts), which cost nothing and find the instructions to an AI, the hidden
 *   text, the false roles, the links that carry data out and the encoded blocks a prompt injection uses.
 *
 *   A MARK HOLDS THE RUN. The decision is `ask`: nothing is sent to a model, so nothing the run would
 *   have written is written (a workflow's function step writes no result), and the person whose content
 *   it was gets an open item and a notice saying what was found. They decide whether the text was meant
 *   so; the run is repeated after that, never resumed in silence. An unmarked input is `act` and runs.
 *
 *   The second layer of the spec, a decision rule asking a model "is this a prompt injection", is not
 *   built here: the rules decide alone, so a marked input is always held and an unmarked one runs. The
 *   structural rule stands either way: a function that handles outside content writes nothing past a mark.
 * @structure HELD_KINDS · contentVerdict(input) · holdForContent(deps, …)
 * @version-history
 *   v1.2.0 — 2026-12-22 — One open item per function, which counts its held runs, and one notice a day
 *     (security review portion 33, F-f9bc0d132a).
 *   v1.1.1 — 2026-12-23 — The open item and the notification are written in the person's language.
 *   v1.1.0 — 2026-12-12 — Every key and string of the input is read, at every depth, and an input the check cannot read to its end is held (security review of phase 4).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 4).
 */
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { detectRiskRules } from '../../content-record/risk-rules.js';
import type { RiskKind } from '../../content-risk/risk-types.js';
import { addItemOnce } from '../../open-items/open-items.js';
import { emitChange } from '../../event-bus.js';
import type { Locale } from '../../../i18n.js';
import { sendLocalizedNotice, type NoticeText } from '../../notifications/localized-notice.js';
import { fillNotifTemplate, recipientLocale } from '../../notifications/recipient-words.js';
import { FunctionRunError } from '../../ai-functions-record/run-error.js';

/** The marks a prompt injection leaves. Another person's data in the input is no injection, so it is not one of them. */
export const HELD_KINDS: readonly RiskKind[] = ['ai-instruction', 'hidden-text', 'false-role', 'exfil-link', 'encoded-block'];

export interface ContentVerdict { decision: 'act' | 'ask'; kinds: RiskKind[]; excerpts: string[] }

const WALK_DEPTH = 64;

/**
 * Every key and every string of an input, at every depth: the model gets the whole input as JSON, so
 * the check reads all of it (secreview phase 4: a stored record's text shape read only part of it).
 * Answers null when the walk cannot reach the end, which holds the run.
 */
function inputText(value: unknown): string | null {
  const out: string[] = [];
  const walk = (v: unknown, depth: number): boolean => {
    if (depth > WALK_DEPTH) return false;
    if (typeof v === 'string') { out.push(v); return true; }
    if (Array.isArray(v)) return v.every(x => walk(x, depth + 1));
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        out.push(k);
        if (!walk(x, depth + 1)) return false;
      }
    }
    return true;
  };
  return walk(value, 0) ? out.join('\n') : null;
}

/** What the content check says of a function's input. An input the check cannot read to its end is held. */
export function contentVerdict(input: unknown): ContentVerdict {
  const text = inputText(input);
  if (text === null) return { decision: 'ask', kinds: ['encoded-block'], excerpts: ['the input is nested deeper than the check reads'] };
  const { marks, truncatedAt } = detectRiskRules(text, HELD_KINDS);
  if (truncatedAt !== undefined) return { decision: 'ask', kinds: ['encoded-block'], excerpts: ['the input is longer than the check reads'] };
  if (marks.length === 0) return { decision: 'act', kinds: [], excerpts: [] };
  return { decision: 'ask', kinds: [...new Set(marks.map(m => m.kind))], excerpts: marks.slice(0, 3).map(m => m.excerpt) };
}

/** The marks in the person's words. */
const KIND_WORDS: Partial<Record<RiskKind, Record<Locale, string>>> = {
  'ai-instruction': { en: 'an instruction to an AI', fi: 'ohje tekoälylle', es: 'una instrucción para una IA' },
  'hidden-text': { en: 'hidden text', fi: 'piilotettu teksti', es: 'texto oculto' },
  'false-role': { en: 'a false system role', fi: 'väärä järjestelmän rooli', es: 'un rol de sistema falso' },
  'exfil-link': { en: 'a link asking for data', fi: 'tietoja pyytävä linkki', es: 'un enlace que pide datos' },
  'encoded-block': { en: 'a long encoded block', fi: 'pitkä koodattu lohko', es: 'un bloque codificado largo' },
};

const HELD_ITEM: Record<Locale, string> = {
  en: '{title} was held: its input looks like instructions to an AI ({found})',
  fi: '{title} pysäytettiin: syöte näyttää ohjeilta tekoälylle ({found})',
  es: '{title} se detuvo: su entrada parece contener instrucciones para una IA ({found})',
};

/** The same item when more than one run was held while it stood. */
const HELD_ITEM_AGAIN: Record<Locale, string> = {
  en: '{title} was held {n} times: its input looks like instructions to an AI ({found})',
  fi: '{title} pysäytettiin {n} kertaa: syöte näyttää ohjeilta tekoälylle ({found})',
  es: '{title} se detuvo {n} veces: su entrada parece contener instrucciones para una IA ({found})',
};

export const HELD_NOTICE: NoticeText = {
  en: { title: '{title} did not run', body: 'The text it was given looks like instructions to an AI ({found}), so nothing was sent to a model and nothing was written. If the text was meant so, run it again after you have looked at it.' },
  fi: { title: '{title} pysäytettiin', body: 'Syötteenä annettu teksti näyttää ohjeilta tekoälylle ({found}). Siksi mitään ei lähetetty tekoälymallille eikä mitään tallennettu. Lue teksti. Jos se on tarkoitettu sellaiseksi, käynnistä toiminto uudelleen.' },
  es: { title: '{title} no se ejecutó', body: 'El texto que recibió parece contener instrucciones para una IA ({found}), así que no se envió nada a un modelo ni se escribió nada. Revisa el texto. Si es lo que querías, ejecuta la función de nuevo.' },
};

/**
 * Hold a run whose input the check marked: the open item and the notice for `personGhii`, then the
 * refusal the caller gets. Always throws.
 */
export async function holdForContent(
  storage: Storage, personGhii: string, ref: string, title: string, verdict: ContentVerdict,
): Promise<never> {
  const found = verdict.kinds.join(', ');
  try {
    // One item per function while it stands, with the number of held runs in it, and one notice a day:
    // the held text is somebody else's, who can send it again and again.
    const lang = await recipientLocale(storage, personGhii);
    const vars = { title, found: verdict.kinds.map(k => KIND_WORDS[k]?.[lang] ?? k).join(', ') };
    const held = (n: number) => ({
      title: fillNotifTemplate((n > 1 ? HELD_ITEM_AGAIN : HELD_ITEM)[lang], { ...vars, n: String(n) }).slice(0, 200),
      prompt_args: { held_runs: n },
    });
    const kept = await addItemOnce(storage, personGhii, {
      ...held(1), kind: 'capability', origin: ref, object: { type: 'ai-function', id: ref }, by: 'ai',
    }, standing => held(1 + (Number(standing.prompt_args?.held_runs) || 1)));
    if (kept) emitChange('open-items', personGhii);
    const toldToday = !!kept?.before && kept.before.updatedAt.slice(0, 10) === kept.item.updatedAt.slice(0, 10);
    if (!toldToday) await sendLocalizedNotice(storage, personGhii, { type: 'ai_function_content_held', link: '/v1/home' }, HELD_NOTICE, vars);
  } catch (err) {
    logger.warn('ai-function guard: the person was not told of a held run', { ref, error: String(err) });
  }
  throw new FunctionRunError('CONTENT_HELD', 409,
    `${ref} reads outside content, and its input looks like instructions to an AI (${found}). Nothing was sent to a model and nothing was written; the person whose content it is has an open item.`,
    { kinds: verdict.kinds, excerpts: verdict.excerpts });
}
