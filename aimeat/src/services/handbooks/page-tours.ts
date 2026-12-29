/**
 * @file src/services/handbooks/page-tours.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The guided tours of this node's own pages, for an AI asked "what is on this page" or
 *   "show me around": which pages have a tour, the link that starts one (`<page>#tour`), and each
 *   tour's steps in English, Finnish and Spanish. Read from public/data/tours.json, the same index the
 *   page walks (public/js/tours/registry.js, components/PageTour.js), and the words from the locales,
 *   so the AI and the screen say the same thing. Served over MCP as aimeat_handbook_get
 *   { tier: "tours" | "tours/<id>" } and over HTTP as GET /v1/prompts/tours/sections[/:id].
 * @structure pageTourPieceIds() · pageTourParts(baseUrl) · pageTourPiece(id, baseUrl)
 * @usage const piece = pageTourPiece('agents', config.baseUrl); if (piece) send(piece.text);
 * @version-history
 *   v1.2.0 — 2026-12-29 — No step counts and no step numbers: the index counts every view's steps, and
 *     the list said 11 for a tour a person walks in 7
 *     (wish-opastuksen-nelj-korjausta-kielen-vaihto-hidas-lataus-turhat-).
 *   v1.1.0 — 2026-12-16 — The tour of one app's page, whose link names the app (`<owner>/<filename>`).
 *   v1.0.0 — 2026-12-13 — Initial (wish-opastettu-kierros-aimeatin-omille-sivuille-asetukset-koti-ch).
 */
import { readFileSync } from 'node:fs';
import { createT } from '../../i18n.js';

interface TourStep { words: string; titleKey?: string; textKey?: string; place?: string }
interface PageTour { id: string; version: number; titleKey: string; address: string; operator?: boolean; steps: TourStep[] }

/** Read once at start, like the index of places (services/node-docs/places.ts). */
const TOURS = (JSON.parse(readFileSync(new URL('../../../public/data/tours.json', import.meta.url), 'utf8')) as { tours: PageTour[] }).tours;

const LANGS = [['en', createT('en')], ['fi', createT('fi')], ['es', createT('es')]] as const;
const en = LANGS[0][1];

/** A word in a language, or '' when that locale has no such key. */
function word(t: (key: string) => string, key: string): string {
    const v = t(key);
    return v && v !== key ? v : '';
}

/**
 * One step, unnumbered: the index holds the steps of every view of a page (the phone's menu beside the
 * wide screen's, a page's two first views), and the page walks only those on the screen, so a number
 * here is not the number the person sees.
 */
function stepLines(step: TourStep): string[] {
    const title = step.titleKey || `${step.words}.title`;
    const text = step.textKey || `${step.words}.text`;
    const lines = [`- ${step.place ? '(lights one place on the page)' : '(a card in the middle of the screen)'}`];
    for (const [lang, t] of LANGS) {
        const head = word(t, title);
        const body = word(t, text);
        if (head || body) lines.push(`   - ${lang}: **${head}** ${body}`.trimEnd());
    }
    return lines;
}

function tourText(tour: PageTour, base: string): string {
    return [
        `# The tour of ${en(tour.titleKey)}`,
        '',
        `Start it for the person with this link: ${base}${tour.address}#tour`,
        'The page walks only the steps whose place is on the screen, so a phone and a wide screen walk different ones, and the person sees the count of their own. The words below are what the person reads; use them when you explain the page, in the person\'s language.',
        '',
        ...tour.steps.flatMap(s => stepLines(s)),
    ].join('\n');
}

function startText(base: string): string {
    return [
        '# Guided tours of this AIMEAT\'s own pages',
        '',
        'A page with a tour has a compass beside the bell at the top. The tour lights one place at a time and says what it is and what it is for; the first visit offers it once.',
        'When the person asks what is on one of these pages, or wants to be shown around, give them the page\'s tour link: the page opens and its tour starts. Read the part `tours/<id>` for the steps in English, Finnish and Spanish.',
        'A link with `<owner>/<filename>` names one app: put in the app\'s owner and file name (aimeat_app_list gives them), and the app\'s own page opens with its tour.',
        '',
        ...TOURS.map(t => `- ${en(t.titleKey)}${t.operator ? ' (only the operator of this AIMEAT)' : ''}: ${base}${t.address}#tour · part \`tours/${t.id}\``),
    ].join('\n');
}

export function pageTourPieceIds(): string[] {
    return ['start', ...TOURS.map(t => t.id)];
}

/** One part by id (`start` or a tour's id), with the node's own address in every link; null for any other id. */
export function pageTourPiece(id: string, baseUrl: string): { id: string; text: string } | null {
    const base = String(baseUrl || '').replace(/\/+$/, '');
    if (id === 'start') return { id, text: startText(base) };
    const tour = TOURS.find(t => t.id === id);
    return tour ? { id, text: tourText(tour, base) } : null;
}

/** The parts with their size, for the listing route. */
export function pageTourParts(baseUrl: string): Array<{ id: string; what: string; chars: number }> {
    return pageTourPieceIds().map(id => ({
        id,
        what: id === 'start' ? 'Every page with a tour, and the link that starts it' : `The steps of the tour of ${en(TOURS.find(t => t.id === id)!.titleKey)}`,
        chars: pageTourPiece(id, baseUrl)!.text.length,
    }));
}
