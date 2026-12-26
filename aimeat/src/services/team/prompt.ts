/**
 * @file src/services/team/prompt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The team for an AI that cannot connect (team setup T9): a prompt that carries the team's
 *   context, its latest decisions, what is open and what waits for the person as TEXT, for Copilot, a
 *   Gemini app outside the United States or any chat without MCP. The person pastes it into their AI,
 *   works there, and brings the result back in one paste: the AI ends its answer with lines tagged
 *   DECISION:, OPEN:, BLOCKER: and WAITING:, which importTeamPaste() reads. The import shows what it would write
 *   first (a dry run) and writes drafts into the team's workspaces through writeWorkspaceDraftsOp, the
 *   one write path every surface takes, so the person's rights, the schemas and the provenance hold.
 *
 *   The prompt's frame is in the person's language; the team's own words stay as they were written.
 * @structure buildTeamPrompt · parsePaste · importTeamPaste
 * @usage
 *   const p = await buildTeamPrompt(deps, caller, orgId);
 *   const out = await importTeamPaste(deps, caller, orgId, text, dryRun);
 * @version-history
 *   v1.4.0 — 2026-12-26 — Work from another team, and the person's own work that came back, are in what waits for them (prompt-work.ts).
 *   v1.3.0 — 2026-12-24 — No prompt when the permission keeps the material from an AI of the person's own; the programs are named when only some may have it (ai-permission/in-short.ts).
 *   v1.2.0 — 2026-12-24 — The apps the team uses are in the prompt, so the AI proposes one of them before a new one.
 *   v1.2.0 — 2026-12-24 — BLOCKER: a pasted matter that stops the work, which the team's unit can take forward.
 *   v1.1.0 — 2026-12-24 — The team's records are read by matters-read.ts; a pasted answer counts as a
 *     matter the person brought to the team (start-store.ts).
 *   2026-12-23 — A decision or an open matter held from an AI reader for its content risk marks is not in
 *     the prompt that reader gets (security review portion 41); teamMatters leaves it out.
 *   v1.0.0 — 2026-11-14 — Initial (wish-tiimipaketti-viisi-syyt-valita-aimeat-nopeasti-k-ytt-n, T9).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { chatLimit, chatRefusal, chatRule } from '../ai-permission/in-short.js';
import { readerFor } from '../classification/reader.js';
import { writeWorkspaceDraftsOp } from '../workspace/tool-ops.js';
import { workspaceCallerOf } from '../workspace/ops-caller.js';
import { teamLang, type TeamLang } from '../../data/team-kit.js';
import { isOpenMatter, teamMatters } from './matters-read.js';
import { noteTeamAct } from './start-store.js';
import { teamStatusFor } from './status.js';
import { teamWaitingFor } from './waiting.js';
import { workLinesFor } from './prompt-work.js';
import { toolsInShort } from './tools.js';

type Deps = { storage: Storage; config: AimeatConfig };
export type TeamDoorFailure = { ok: false; status: number; code: string; message: string };

const FRAME: Record<TeamLang, { intro: (team: string) => string; context: string; decisions: string; open: string; waiting: string; tools: string; none: string; back: string }> = {
    fi: {
        intro: team => `Autat minua tiimissä "${team}". Alla on tiimin tilanne. Käytä sitä, kun vastaat ja kirjoitat. Lähettämistä, maksamista ja poistamista et tee itse: kirjoita luonnos.`,
        context: 'Tiimin konteksti', decisions: 'Viimeisimmät päätökset', open: 'Avoimet asiat', waiting: 'Odottaa minua', tools: 'Sovellukset, joita tiimi käyttää', none: '(ei mitään)',
        back: 'Kun olemme valmiita, lopeta vastauksesi riveillä, jotka tuon takaisin tiimille. Yksi asia rivillä, ja rivin alkuun aina englanninkielinen merkki:\nDECISION: päätös | perustelu\nOPEN: avoin asia\nBLOCKER: este, johon työ pysähtyy\nWAITING: asia, joka odottaa ihmistä',
    },
    en: {
        intro: team => `You help me in the team "${team}". Below is where the team stands. Use it when you answer and write. Do not send, pay or delete yourself: write a draft.`,
        context: 'Team context', decisions: 'Latest decisions', open: 'Open matters', waiting: 'Waiting for me', tools: 'Apps the team uses', none: '(nothing)',
        back: 'When we are done, end your answer with lines I bring back to the team. One matter per line, each starting with its tag:\nDECISION: the decision | why\nOPEN: an open matter\nBLOCKER: something that stops the work\nWAITING: something that waits for a person',
    },
    es: {
        intro: team => `Me ayudas en el equipo "${team}". Abajo está la situación del equipo. Úsala cuando respondas y escribas. No envíes, pagues ni borres por tu cuenta: escribe un borrador.`,
        context: 'Contexto del equipo', decisions: 'Últimas decisiones', open: 'Asuntos abiertos', waiting: 'Pendiente de mí', tools: 'Aplicaciones que usa el equipo', none: '(nada)',
        back: 'Cuando terminemos, acaba tu respuesta con líneas que llevo de vuelta al equipo. Un asunto por línea, cada una con su etiqueta en inglés:\nDECISION: la decisión | por qué\nOPEN: un asunto abierto\nBLOCKER: algo que detiene el trabajo\nWAITING: algo que espera a una persona',
    },
};

const line = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/** The prompt for one team the caller is in, in the caller's language. */
export async function buildTeamPrompt(deps: Deps, caller: CallerContext, orgId: string): Promise<TeamDoorFailure | { ok: true; prompt: string; language: TeamLang }> {
    if (!caller.owner || caller.visitor) return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Teams belong to an account of this node' };
    const { storage } = deps;
    const reader = readerFor(deps, caller.auth);
    const locale = (await storage.getGHIIByOwner(caller.owner))?.locale ?? null;
    const lang = teamLang(locale) ?? 'en';
    const [team] = (await teamStatusFor(storage, deps.config, reader, caller.owner, locale, orgId)) ?? [];
    if (!team) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No team with that organism_id that you are in' };
    const rule = await chatRule(storage, deps.config, orgId, Object.values(team.workspaces));
    if (rule.refused) return { ok: false, status: 409, code: 'AI_NOT_ALLOWED', message: chatRefusal(rule.refused, lang) };
    const limit = chatLimit(rule.programs, lang);
    const who = { sub: caller.principal, ownerName: caller.owner, accessorGaii: caller.ownerGhii };
    const matters = await teamMatters(deps, reader, who, orgId, team.workspaces);
    const decisions = matters.decisions.map(m => m.value).slice(0, 10);
    const open = matters.items.map(m => m.value).filter(isOpenMatter).slice(0, 15);
    const waiting = (await teamWaitingFor(deps, caller)).items.filter(i => i.organism_id === orgId);
    const work = await workLinesFor(deps, caller, orgId, { lang, programs: rule.programs });
    const tools = await toolsInShort(deps, caller, orgId);
    const f = FRAME[lang];
    const list = (rows: string[]) => (rows.length ? rows.map(r => `- ${r}`).join('\n') : f.none);
    const prompt = [
        f.intro(team.name),
        ...(limit ? [limit] : []),
        `## ${f.context}\n${team.context?.core?.trim() || f.none}`,
        `## ${f.decisions}\n${list(decisions.map(d => [line(d.title), line(d.decision), line(d.why)].filter(Boolean).join(': ')))}`,
        `## ${f.open}\n${list(open.map(o => line(o.title)))}`,
        `## ${f.waiting}\n${list([...waiting.map(w => `${w.title}${w.detail ? `: ${line(w.detail)}` : ''}`), ...work.rows])}`,
        ...(work.page ? [work.page] : []),
        // Only when there are some: an empty list says nothing about the team's work.
        ...(tools.length ? [`## ${f.tools}\n${list(tools.map(a => [a.name, line(a.used_for) || line(a.description), a.url ?? ''].filter(Boolean).join(': ')))}`] : []),
        f.back,
    ].join('\n\n');
    return { ok: true, prompt, language: lang };
}

export interface PastedEntry { tag: 'DECISION' | 'OPEN' | 'BLOCKER' | 'WAITING'; title: string; why?: string }

/** The tagged lines of a pasted answer. Anything else in the text is left out. */
export function parsePaste(text: string): PastedEntry[] {
    const out: PastedEntry[] = [];
    for (const raw of String(text ?? '').split(/\r?\n/)) {
        const m = /^\s*[-*]?\s*(DECISION|OPEN|BLOCKER|WAITING)\s*:\s*(.+)$/i.exec(raw);
        if (!m) continue;
        const tag = m[1].toUpperCase() as PastedEntry['tag'];
        const [title, why] = m[2].split('|').map(s => s.trim());
        if (!title) continue;
        out.push({ tag, title: title.slice(0, 500), ...(tag === 'DECISION' && why ? { why: why.slice(0, 2000) } : {}) });
        if (out.length >= 50) break;
    }
    return out;
}

/** Bring a pasted answer back into the team: a dry run unless `dryRun` is false. */
export async function importTeamPaste(deps: Deps, caller: CallerContext, orgId: string, text: unknown, dryRun: boolean): Promise<TeamDoorFailure | { ok: true; dry_run: boolean; entries: PastedEntry[]; written: number }> {
    if (!caller.owner || caller.visitor) return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Teams belong to an account of this node' };
    if (typeof text !== 'string' || !text.trim()) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'text is the pasted answer' };
    if (text.length > 100_000) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'the pasted answer is longer than 100 000 characters' };
    const reader = readerFor(deps, caller.auth);
    const [team] = (await teamStatusFor(deps.storage, deps.config, reader, caller.owner, null, orgId)) ?? [];
    if (!team) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No team with that organism_id that you are in' };
    const entries = parsePaste(text);
    if (dryRun || !entries.length) return { ok: true, dry_run: dryRun, entries, written: 0 };
    const opsCaller = workspaceCallerOf({ principal: caller.principal, ownerName: caller.owner, roles: [...caller.roles], scopes: caller.scopes }, deps.config);
    const stamp = Date.now().toString(36);
    const today = new Date().toISOString().slice(0, 10);
    const byWs = new Map<string, { space: string; id: string; value: Record<string, unknown> }[]>();
    entries.forEach((e, i) => {
        const id = `pasted-${stamp}-${i + 1}`;
        if (e.tag === 'DECISION') {
            (byWs.get(team.workspaces.decisions) ?? byWs.set(team.workspaces.decisions, []).get(team.workspaces.decisions)!)
                .push({ space: 'decision', id, value: { id, title: e.title, decision: e.title, ...(e.why ? { why: e.why } : {}), date: today, by: caller.owner } });
        } else if (e.tag === 'OPEN' || e.tag === 'BLOCKER') {
            (byWs.get(team.workspaces.shared) ?? byWs.set(team.workspaces.shared, []).get(team.workspaces.shared)!)
                .push({ space: 'item', id, value: { id, title: e.title, status: 'open', owner: caller.owner, ...(e.tag === 'BLOCKER' ? { kind: 'blocker' } : {}) } });
        } else {
            (byWs.get(team.workspaces.waiting) ?? byWs.set(team.workspaces.waiting, []).get(team.workspaces.waiting)!)
                .push({ space: 'waiting', id, value: { id, title: e.title, kind: 'other', status: 'open', by: caller.owner } });
        }
    });
    let written = 0;
    for (const [ws, items] of byWs) {
        const r = await writeWorkspaceDraftsOp(deps, opsCaller, { organismId: orgId, ws, items, pipeline: 'team.paste' });
        if (!r.ok) return { ok: false, status: r.status ?? 400, code: r.code ?? 'REFUSED', message: r.message ?? 'The team refused the write' };
        written += items.length;
    }
    await noteTeamAct(deps.storage, caller.ownerGhii, orgId);
    return { ok: true, dry_run: false, entries, written };
}
