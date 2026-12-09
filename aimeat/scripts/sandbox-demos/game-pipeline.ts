/**
 * @file scripts/sandbox-demos/game-pipeline.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The game studio demo for the Workflows page's loops, branches, sub-workflows, spending
 *   limits and run logs: an organism "Pelistudio" with three workspaces (design, graphics, code), three
 *   members with agents, and workflows whose runs stand in the states the page has words for.
 *
 *   WHAT A PERSON SEES. The studio lead (the first owner) publishes three workflows. In Grafiikka,
 *   "hahmografiikka" sketches one character with an AI step on the artist's account (the second
 *   owner) and asks the lead to review it, in a while loop of at most two rounds that repeats while the
 *   lead answers "redo"; it asks the lead when a round produces nothing new (on_no_progress ask). In
 *   Suunnittelu, "hahmopaketti" writes a brief with AI, fans out over the characters in its variable
 *   `hahmot` to "hahmografiikka" (one child run per character, in the other workspace), designs two
 *   levels in a for loop on the coder's account (the third owner), and joins both lines in a step the
 *   coder's agent does; a spending limit of 0.20 USD covers the whole tree and asks at the limit
 *   (on_cost_limit ask). In Koodi, "tasosuunnittelu" designs six levels in a for loop under a limit of
 *   0.01 USD that stops the run.
 *
 *   Runs, each found again by its variable `era`: "valmis" is done, every character reviewed in two
 *   rounds; "raja" waits at the review loop's limit for the lead's answer; "evatty" was started by the
 *   coder, who does not read Grafiikka, so every child run was refused and the run stopped short; and
 *   "katto" of "tasosuunnittelu" stopped at its spending limit.
 *
 *   THE MODEL. Every AI step's prompt carries STUDIO_MARK, which the sandbox's completion stand-in
 *   (scripts/lib/fake-mail-server.ts) answers with the words after the mark and a charge of 0.004 USD,
 *   so a round produces something new and a limit is reached. The demo needs that stand-in, so it is
 *   reached by name only and is not in SANDBOX_DEMOS, which test/e2e-sandbox-demos.ts runs.
 *
 *   RUN IT AGAIN. Everything is found on the node first, by name or id; a run by its `era`. What is
 *   there is left as it is and what is missing is made.
 * @structure the names and ids · definitions() · ensure*() · driveMain() · driveLevels() · runGamePipeline()
 * @usage
 *   cd aimeat && pnpm sandbox --demo game-pipeline
 *   import { gamePipelineDemo } from './sandbox-demos/game-pipeline.js';
 * @version-history
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L8).
 */
import { demoClient, sleep, type DemoContext, type DemoOwner, type DemoResult, type SandboxDemo } from './client.js';

export const ORG_NAME = 'Pelistudio';
export const WS_DESIGN = 'Suunnittelu';
export const WS_GRAPHICS = 'Grafiikka';
export const WS_CODE = 'Koodi';
export const MAIN = 'hahmopaketti';
export const CHILD = 'hahmografiikka';
export const LEVELS = 'tasosuunnittelu';
/** The mark the sandbox's completion stand-in answers at a price (scripts/lib/fake-mail-server.ts STUDIO_MARK). */
const MARK = 'SANDBOX-STUDIO';
const CHARACTERS = '["Ritari","Velho","Lohikäärme"]';

type Goal = 'valmis' | 'raja' | 'evatty' | 'katto';
type Step = { state: string; taskIds?: string[]; branches?: Array<{ index: number; value: string; state: string; child?: { runId: string; ws?: string } }> };
type Run = { runId: string; status: string; vars: Record<string, string>; steps: Record<string, Step>; loops?: Record<string, { round: number; status: string }> };
const TERMINAL = new Set(['done', 'partial', 'red', 'stopped', 'cancelled', 'refused']);
const str = { type: 'string' };
const RECORD = { type: 'object', additionalProperties: true, properties: {
    id: str, text: str, value: str, pick: str, other: str, by: str, owner: str, answeredAt: str, hahmo: str,
    picks: { type: 'array', items: str }, byIsHuman: { type: 'boolean' },
} };

// ── The definitions ────────────────────────────────────────────────────────────
function definitions(org: string, ws: { design: string; graphics: string; code: string }, lead: DemoOwner, artist: DemoOwner, coder: DemoOwner) {
    const key = (w: string, ns: string, id: string) => `organism.${org}.w.${w}.${ns}.${id}`;
    const g = (id: string) => key(ws.graphics, 'hahmot', id);
    const d = (id: string) => key(ws.design, 'paketti', id);
    const c = (id: string) => key(ws.code, 'kentat', id);
    const era = { name: 'era', type: 'string', description: { fi_FI: 'Ajon tunnus', en_US: 'The run\'s label' }, default: '' };
    const child = {
        title: { fi_FI: 'Hahmografiikka', en_US: 'Character art' },
        description: { fi_FI: 'Tekoäly luonnostelee hahmon, ja pääsuunnittelija katselmoi sen. Luonnos tehdään uudelleen, kunnes se hyväksytään, enintään kahdesti.', en_US: 'AI sketches a character and the lead reviews it. The sketch is made again until it is approved, at most twice.' },
        trigger: { kind: 'manual' }, on_step_fail: 'inspect', maxCostUsd: 0.1, on_no_progress: 'ask',
        vars: [{ name: 'hahmo', type: 'string', description: { fi_FI: 'Hahmo', en_US: 'Character' }, default: 'Ritari' }],
        loops: [{ id: 'katselmointi', kind: 'while', first: 'luonnos', last: 'katselmoi', max: 2,
            while: { kind: 'deterministic', key: g('arvio-{hahmo}-{run}'), op: 'json_field', path: 'pick', equals: 'uudelleen' } }],
        steps: [
            { id: 'luonnos', by: { owner: artist.name }, description: { fi_FI: 'Luonnostele hahmo', en_US: 'Sketch the character' }, required_to_function: 'none', timeout_min: 10,
                action: { kind: 'ai', prompt: `${MARK}: hahmon {hahmo} luonnos, kierros {round_katselmointi}`, result_to_key: g('luonnos-{hahmo}-{run}') } },
            { id: 'katselmoi', after: ['luonnos'], by: { owner: lead.name }, description: { fi_FI: 'Katselmoi luonnos', en_US: 'Review the sketch' }, required_to_function: 'none', timeout_min: 2880,
                action: { kind: 'human-input', work: 'approve', about_key: g('luonnos-{hahmo}-{run}'), reviews_key: g('luonnos-{hahmo}-{run}'),
                    question: { header: 'Luonnos', prompt: 'Hyväksytkö hahmon {hahmo} luonnoksen?', options: [{ id: 'hyvaksy', label: 'Hyväksy' }, { id: 'uudelleen', label: 'Tee uudelleen' }] },
                    answer_to_key: g('arvio-{hahmo}-{run}'), on_timeout: 'fail' } },
        ],
    };
    const main = {
        title: { fi_FI: 'Hahmopaketti', en_US: 'Character pack' },
        description: { fi_FI: 'Tekoäly kirjoittaa esittelyn, jokainen hahmo piirretään Grafiikka-työtilan työnkululla, kaksi kenttää suunnitellaan, ja koodarin agentti kokoaa paketin.', en_US: 'AI writes a brief, each character is drawn by the Grafiikka workspace\'s workflow, two levels are designed, and the coder\'s agent assembles the pack.' },
        trigger: { kind: 'manual' }, on_step_fail: 'inspect', maxCostUsd: 0.2, on_cost_limit: 'ask',
        vars: [{ name: 'hahmot', type: 'string', description: { fi_FI: 'Hahmot JSON-listana', en_US: 'The characters as a JSON list' }, default: CHARACTERS }, era],
        loops: [{ id: 'tasot', kind: 'for', first: 'taso', last: 'taso', count: 2, max: 2 }],
        steps: [
            { id: 'esittely', by: { owner: lead.name }, description: { fi_FI: 'Kirjoita esittely', en_US: 'Write the brief' }, required_to_function: 'none', timeout_min: 10,
                action: { kind: 'ai', prompt: `${MARK}: pelin esittely ajolle {era}`, result_to_key: d('esittely-{run}') } },
            { id: 'grafiikka', after: ['esittely'], description: { fi_FI: 'Piirrä hahmot', en_US: 'Draw the characters' }, required_to_function: 'none', timeout_min: 2880,
                for_each: { from_var: 'hahmot', as: 'hahmo', max: 3 },
                action: { kind: 'workflow', workflow: CHILD, ws: ws.graphics, vars: { hahmo: '{hahmo}' } } },
            { id: 'taso', after: ['esittely'], by: { owner: coder.name }, description: { fi_FI: 'Suunnittele kenttä', en_US: 'Design a level' }, required_to_function: 'none', timeout_min: 10,
                action: { kind: 'ai', prompt: `${MARK}: kenttä {round_tasot} ajolle {era}`, result_to_key: d('taso-{round_tasot}-{run}') } },
            { id: 'kokoa', after: ['grafiikka', 'taso'], join: { mode: 'count', count: 2 }, agent: 'koodari', by: { owner: coder.name }, description: { fi_FI: 'Kokoa paketti', en_US: 'Assemble the pack' }, required_to_function: 'none', timeout_min: 60,
                success_signal: { kind: 'deterministic', key: d('peli-{run}'), op: 'nonempty' } },
        ],
    };
    const levels = {
        title: { fi_FI: 'Tasosuunnittelu', en_US: 'Level design' },
        description: { fi_FI: 'Tekoäly suunnittelee kuusi kenttää peräkkäin. Kulukatto on pieni, joten ajo pysähtyy kattoon.', en_US: 'AI designs six levels in a row. The spending limit is small, so the run stops at it.' },
        trigger: { kind: 'manual' }, on_step_fail: 'inspect', maxCostUsd: 0.01, on_cost_limit: 'stop', vars: [era],
        loops: [{ id: 'kentat', kind: 'for', first: 'kentta', last: 'kentta', count: 6, max: 6 }],
        steps: [
            { id: 'kentta', by: { owner: coder.name }, description: { fi_FI: 'Suunnittele kenttä', en_US: 'Design a level' }, required_to_function: 'none', timeout_min: 10,
                action: { kind: 'ai', prompt: `${MARK}: kenttä {round_kentat} ajolle {era}`, result_to_key: c('kentta-{round_kentat}-{run}') } },
        ],
    };
    return { child, main, levels };
}

// ── The demo ───────────────────────────────────────────────────────────────────
async function runGamePipeline(ctx: DemoContext): Promise<DemoResult> {
    const [lead, artist, coder] = ctx.owners;
    if (!lead || !artist || !coder) throw new Error('the game-pipeline demo needs three owners: a lead, an artist and a coder');
    const api = demoClient(ctx.baseUrl);
    const log = ctx.log;

    const mine = await api.must<{ organisms: Array<{ id: string; name: string; createdBy?: string }> }>(lead, 'GET', `/v1/organisms?member=${encodeURIComponent(lead.name)}`);
    let org = mine.organisms.find(o => o.name === ORG_NAME && o.createdBy === lead.name)?.id ?? '';
    if (org) log(`found the organism "${ORG_NAME}" (${org})`);
    else {
        const made = await api.must<{ organism: { id: string } }>(lead, 'POST', '/v1/organisms', { name: ORG_NAME, description: 'Esimerkkistudio työnkulun silmukoille, haaroille ja alityönkuluille', type: 'team', visibility: 'private' });
        org = made.organism.id;
        log(`made the organism "${ORG_NAME}" (${org})`);
    }

    // The three workspaces, each with the one namespace its workflows write.
    const spaces = await api.must<{ workspaces: Array<{ id: string; name: string; archived?: boolean }> }>(lead, 'GET', `/v1/organisms/${org}/workspaces`);
    const ensureSpace = async (name: string, ns: string): Promise<string> => {
        const found = spaces.workspaces.find(w => w.name === name && !w.archived)?.id;
        if (found) { log(`found the workspace "${name}" (${found})`); return found; }
        const made = await api.must<{ ws: string }>(lead, 'POST', `/v1/organisms/${org}/workspaces`, {
            name,
            manifest: { objectTypes: [{ name: ns, schemaRef: `schema:${ns}@1`, namespace: ns, backing: 'memory', writeRole: 'member', mode: 'records' }] },
            schemas: { [ns]: RECORD },
        });
        log(`made the workspace "${name}" (${made.ws})`);
        return made.ws;
    };
    const ws = { design: await ensureSpace(WS_DESIGN, 'paketti'), graphics: await ensureSpace(WS_GRAPHICS, 'hahmot'), code: await ensureSpace(WS_CODE, 'kentat') };

    // The artist works in Grafiikka; the coder in Suunnittelu and Koodi, and does not read Grafiikka.
    const members = await api.must<{ members: Array<{ ghii: string; status: string }> }>(lead, 'GET', `/v1/organisms/${org}/members`);
    for (const m of [artist, coder]) {
        if (!members.members.some(x => x.ghii === m.name && x.status === 'active')) {
            await api.must(lead, 'POST', `/v1/organisms/${org}/members`, { ghii: m.name });
            log(`added ${m.name} to the organism`);
        }
    }
    const grant = async (who: DemoOwner, space: string, name: string) => {
        const roster = await api.must<{ members: Array<{ owner: string }> }>(lead, 'GET', `/v1/organisms/${org}/workspace-access?ws=${space}`);
        if (roster.members.some(x => x.owner === who.name)) return;
        await api.must(lead, 'POST', `/v1/organisms/${org}/workspace-access/grant`, { ws: space, grantee: who.name, role: 'contributor' });
        log(`gave ${who.name} the contributor role in "${name}"`);
    };
    await grant(artist, ws.graphics, WS_GRAPHICS);
    await grant(coder, ws.design, WS_DESIGN);
    await grant(coder, ws.code, WS_CODE);

    // Each member's agent: the artist's sketcher and the coder's assembler.
    for (const [who, name] of [[artist, 'piirtaja'], [coder, 'koodari']] as const) {
        const agents = await api.must<{ agents: Array<{ name: string; owner?: string }> }>(who, 'GET', '/v1/agents');
        if (agents.agents.some(a => a.name === name && (a.owner ?? who.name) === who.name)) continue;
        await api.must(who, 'POST', '/v1/agents', { name, owner: who.name, capabilities: ['memory'] });
        log(`made ${who.name}'s agent ${name}`);
    }

    const at = (space: string) => `organism=${org}&ws=${space}`;
    const defs = definitions(org, ws, lead, artist, coder);
    const ensurePublished = async (id: string, space: string, def: unknown) => {
        const r = await api.call<{ installed: unknown }>(lead, 'GET', `/v1/workflows/${id}?${at(space)}`);
        if (r.status < 400 && r.data?.installed) { log(`found the published workflow ${id}`); return; }
        await api.must(lead, 'PUT', `/v1/workflows/${id}?${at(space)}`, def);
        await api.must(lead, 'POST', `/v1/workflows/${id}/publish?${at(space)}`);
        log(`saved and published the workflow ${id}`);
    };
    // The child first: the main workflow's step is bound to its published version at save.
    await ensurePublished(CHILD, ws.graphics, defs.child);
    await ensurePublished(MAIN, ws.design, defs.main);
    await ensurePublished(LEVELS, ws.code, defs.levels);
    for (const who of [artist, coder]) {
        const asked = await api.must<{ consents: Array<{ organism: string; ws: string; workflow: string; step: string; state: string }> }>(who, 'GET', '/v1/workflows/consents');
        for (const cn of asked.consents.filter(x => x.organism === org && x.state === 'waiting')) {
            await api.must(who, 'POST', `/v1/workflows/${cn.workflow}/steps/${cn.step}/consent?${at(cn.ws)}`, { decision: 'allow' });
            log(`${who.name} allowed the step ${cn.workflow}/${cn.step}`);
        }
    }

    const runsOf = async (id: string, space: string) => (await api.must<{ runs: Run[] }>(lead, 'GET', `/v1/workflows/${id}/runs?${at(space)}&limit=50`)).runs;
    const ids: Record<string, string> = { organism: org, design: ws.design, graphics: ws.graphics, code: ws.code };
    const d: DriveCtx = { api, lead, coder, org, ws, log };
    // One run of a workflow is in flight at a time, so the run that stays waiting ("raja") starts last.
    for (const [goal, starter, vars] of [['valmis', lead, {}], ['evatty', coder, {}], ['raja', lead, { hahmot: '["Ritari"]' }]] as const) {
        const runs = await runsOf(MAIN, ws.design);
        const found = runs.find(r => r.vars?.era === goal);
        let runId = found?.runId ?? '';
        if (!found) {
            const started = await api.must<{ runId?: string; skipped?: boolean }>(starter, 'POST', `/v1/workflows/${MAIN}/run?${at(ws.design)}`, { mode: 'full', target: 'live', vars: { era: goal, ...vars } });
            if (!started.runId || started.skipped || runs.some(r => r.runId === started.runId)) throw new Error(`the run "${goal}" did not start: another run of ${MAIN} is in flight (${JSON.stringify(started)})`);
            runId = started.runId;
            log(`${starter.name} started the run "${goal}" of ${MAIN}`);
        }
        await driveMain(d, goal, runId, !found);
        ids[goal] = runId;
    }
    const levelRun = (await runsOf(LEVELS, ws.code)).find(r => r.vars?.era === 'katto');
    ids.katto = levelRun?.runId ?? (await api.must<{ runId: string }>(lead, 'POST', `/v1/workflows/${LEVELS}/run?${at(ws.code)}`, { mode: 'full', target: 'live', vars: { era: 'katto' } })).runId;
    if (!levelRun) log(`started the run "katto" of ${LEVELS}`);
    await driveLevels(d, ids.katto, !levelRun);

    const page = (space: string, wf: string, run?: string) => `${ctx.baseUrl}/v1/profile?tab=workflows&org=${encodeURIComponent(org)}&ws=${encodeURIComponent(space)}&workflow=${wf}${run ? `&run=${run}` : ''}`;
    return {
        ids,
        open: [
            { what: 'the pipeline: graph, findings, cost and health', url: page(ws.design, MAIN), signIn: lead.name },
            { what: 'run "valmis": done, each character reviewed in two rounds, child runs and the run log', url: page(ws.design, MAIN, ids.valmis), signIn: lead.name },
            { what: 'run "raja": waits at the review loop\'s limit for your answer', url: page(ws.design, MAIN, ids.raja), signIn: lead.name },
            { what: 'run "evatty": the coder started it and every child run was refused', url: page(ws.design, MAIN, ids.evatty), signIn: lead.name },
            { what: 'run "katto" of the level design: stopped at its spending limit', url: page(ws.code, LEVELS, ids.katto), signIn: lead.name },
            { what: 'the coder\'s view: Grafiikka is not shown in the graph', url: page(ws.design, MAIN), signIn: coder.name },
        ],
    };
}

// ── Taking a run to its state ──────────────────────────────────────────────────
interface DriveCtx {
    api: ReturnType<typeof demoClient>;
    lead: DemoOwner; coder: DemoOwner;
    org: string; ws: { design: string; graphics: string; code: string };
    log: (line: string) => void;
}

/** The answer the lead gives a character's review in a round: "valmis" redoes once, "raja" redoes every time. */
const reviewPick = (goal: Goal, round: number): string => (goal === 'valmis' && round >= 2 ? 'hyvaksy' : 'uudelleen');

async function driveMain(d: DriveCtx, goal: Goal, runId: string, fresh: boolean): Promise<void> {
    const { api, lead, coder, org, ws, log } = d;
    const q = (space: string) => `organism=${org}&ws=${space}`;
    const answered = new Set<string>();
    let assembled = false;
    const until = Date.now() + 180_000;
    for (;;) {
        const r = await api.must<Run>(lead, 'GET', `/v1/workflows/${MAIN}/runs/${runId}?${q(ws.design)}`);
        const children = (r.steps.grafiikka?.branches ?? []).map(b => b.child).filter((c): c is { runId: string } => !!c?.runId);
        let asking = false;
        for (const ch of children) {
            const c = await api.call<Run>(lead, 'GET', `/v1/workflows/${CHILD}/runs/${ch.runId}?${q(ws.graphics)}`);
            if (c.status >= 400) continue;
            const loop = c.data.loops?.katselmointi;
            if (loop?.status === 'asking') { asking = true; continue; }
            const tag = `${ch.runId}:${loop?.round ?? 1}`;
            if (c.data.steps.katselmoi?.state === 'waiting-human' && !answered.has(tag)) {
                await api.must(lead, 'POST', `/v1/workflows/${CHILD}/runs/${ch.runId}/steps/katselmoi/answer?${q(ws.graphics)}`, { picks: [reviewPick(goal, loop?.round ?? 1)] });
                answered.add(tag);
            }
        }
        if (goal === 'raja' && asking) { log(`run "${goal}": ${fresh ? 'taken to' : 'found at'} the review loop's limit question`); return; }
        if (goal !== 'raja' && TERMINAL.has(r.status)) {
            const states = Object.entries(r.steps).map(([k, v]) => `${k}:${v.state}`).join(' ');
            if (fresh && goal === 'valmis' && r.status !== 'done') throw new Error(`run "${goal}" ended ${r.status}, not done (${states})`);
            log(`run "${goal}": ${fresh ? 'ended' : 'found'} ${r.status} (${states})`);
            return;
        }
        const k = r.steps.kokoa;
        if (k?.state === 'dispatched' && k.taskIds?.length && !assembled) {
            await api.must(coder, 'POST', `/v1/organisms/${org}/workspace/records/publish`, { ws: ws.design, namespace: 'paketti', records: [{ id: `peli-${runId}`, value: { text: 'Paketti koottu' } }] });
            await api.must(coder, 'POST', `/v1/agents/koodari/tasks/${k.taskIds[0]}/complete`, { message: 'paketti koottu', model: 'sandbox/refinery-model', cost_usd: 0.03 });
            assembled = true;
        }
        if (Date.now() > until) throw new Error(`run "${goal}" did not reach its state within 180 s: ${r.status} ${JSON.stringify(Object.fromEntries(Object.entries(r.steps).map(([s, v]) => [s, v.state])))}`);
        await sleep(400);
    }
}

async function driveLevels(d: DriveCtx, runId: string, fresh: boolean): Promise<void> {
    const { api, lead, org, ws, log } = d;
    const until = Date.now() + 120_000;
    for (;;) {
        const r = await api.must<Run>(lead, 'GET', `/v1/workflows/${LEVELS}/runs/${runId}?organism=${org}&ws=${ws.code}`);
        if (TERMINAL.has(r.status)) {
            if (fresh && r.status !== 'stopped') throw new Error(`run "katto" ended ${r.status}, not stopped: ${JSON.stringify(r.loops)}`);
            log(`run "katto": ${fresh ? 'ended' : 'found'} ${r.status} after round ${r.loops?.kentat?.round ?? '?'}`);
            return;
        }
        if (Date.now() > until) throw new Error(`run "katto" did not end within 120 s: ${r.status}`);
        await sleep(400);
    }
}

export const gamePipelineDemo: SandboxDemo = {
    name: 'game-pipeline',
    summary: 'a game studio organism with three workspaces: a pipeline that fans out to a sub-workflow with a review loop, a for loop, a join and spending limits, with runs done, waiting at a loop limit, refused and stopped at the limit',
    run: runGamePipeline,
};
