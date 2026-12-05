/**
 * @file scripts/sandbox-demos/team-workflows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workspace workflow demo: an organism with one workspace and three members, a
 *   five-step invoice approval with runs in three states, a second workflow whose first step waits
 *   for its doer, a draft, and one group made by hand.
 *
 *   WHAT A PERSON SEES. The first owner manages the organism and published both workflows; the
 *   second is the bookkeeper, whose agent reads each invoice and whose AI account proposes the
 *   posting; the third is the supervisor, who approves. Invoice 2026-1185 was returned, corrected and
 *   is done, with the payment step not taken by choice. Invoice 2026-1184 was approved and its
 *   payment agent produced nothing, so the run stopped short (partial). Invoice 2026-1187 waits for
 *   the supervisor's answer. The reminder workflow's AI step is given to the supervisor, who has not
 *   allowed it, so its run waits for its doer and the supervisor has a consent request. The
 *   bookkeeper has a draft that waits for a manager to publish it.
 *
 *   RUN IT AGAIN. Everything is found on the node first: the organism by its name among the first
 *   owner's organisms, the workspace by its name, members, grants, agents and the group by name, a
 *   workflow by its id, a run by the invoice row it started from. What is there is left as it is;
 *   what is missing is made. A run that a person moved on by hand is reported and left alone.
 * @structure ORG_NAME and the ids · definitions (approval, reminder) · ensure*() steps · drive() ·
 *   runTeamWorkflows()
 * @usage
 *   cd aimeat && pnpm sandbox --demo team-workflows
 *   import { teamWorkflowsDemo } from './sandbox-demos/team-workflows.js';
 *   const made = await teamWorkflowsDemo.run({ baseUrl, owners, log: console.log });
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Initial: the seed script that set up the first look at workspace
 *     workflows, made a module that finds what it made before instead of keeping a state file.
 */
import { demoClient, sleep, waitFor, type DemoContext, type DemoOwner, type DemoResult, type SandboxDemo } from './client.js';

/** The organism's name: how a later run finds it among the first owner's organisms. */
export const ORG_NAME = 'Tilitoimisto Esimerkki';
export const WS_NAME = 'Ostolaskut';
export const APPROVAL = 'ostolaskun-hyvaksynta';
export const REMINDER = 'muistutus-eraantyvista';
export const DRAFT = 'kuukauden-tasmaytys';
export const GROUP_ID = 'talouden-esihenkilot';
export const GROUP_NAME = 'Talouden esihenkilöt';

/** The three invoices, and where each run is taken. */
export const INVOICES = [
    { rowId: '2026-1184', toimittaja: 'Pohjan Sähkö Oy', summa: '1 240,00 €', erapaiva: '19.12.2026', goal: 'partial' },
    { rowId: '2026-1185', toimittaja: 'Kirjapaino Aalto Oy', summa: '389,50 €', erapaiva: '22.12.2026', goal: 'done' },
    { rowId: '2026-1187', toimittaja: 'Siivouspalvelu Kirkas Oy', summa: '612,00 €', erapaiva: '28.12.2026', goal: 'waiting' },
] as const;

type Goal = (typeof INVOICES)[number]['goal'];
type Step = { state: string; taskIds?: string[] };
type Run = { runId: string; status: string; vars: Record<string, string>; steps: Record<string, Step> };

const TERMINAL = new Set(['done', 'partial', 'failed', 'stopped', 'cancelled']);
const str = { type: 'string' };

// ── The definitions ────────────────────────────────────────────────────────────
function definitions(org: string, ws: string, lead: DemoOwner, kp: DemoOwner, eh: DemoOwner) {
    const key = (id: string) => `organism.${org}.w.${ws}.laskut.${id}`;
    const decided = (pick: string) => ({ kind: 'deterministic', key: key('p-{event_row_id}'), op: 'json_field', path: 'pick', equals: pick });
    const there = (id: string) => ({ kind: 'deterministic', key: key(id), op: 'nonempty' });
    const approval = {
        title: { fi_FI: 'Ostolaskun hyväksyntä', en_US: 'Purchase invoice approval' },
        description: { fi_FI: 'Agentti lukee laskun, malli ehdottaa tiliöinnin, esihenkilö päättää, ja päätöksen mukainen haara tehdään.', en_US: 'An agent reads the invoice, a model proposes the posting, a supervisor decides, and the branch the decision names is done.' },
        trigger: { kind: 'event', on: 'workspace.rows', match: { organism: org, workspace: ws, space: 'saapunut' } },
        on_step_fail: 'inspect', vars: [], maxCostUsd: 0.5,
        steps: [
            { id: 'lue', agent: 'laskubotti', by: { owner: kp.name }, description: { fi_FI: 'Lue lasku', en_US: 'Read the invoice' }, required_to_function: 'none', timeout_min: 60, success_signal: there('l-{event_row_id}') },
            {
                id: 'tilioi', after: ['lue'], by: { owner: kp.name }, description: { fi_FI: 'Tiliöintiehdotus', en_US: 'Posting proposal' }, required_to_function: there('l-{event_row_id}'), timeout_min: 10,
                action: { kind: 'ai', prompt: 'Ehdota kirjanpidon tili alla olevalle ostolaskulle. Vastaa yhdellä rivillä: tilin numero ja nimi.', input_keys: [key('l-{event_row_id}')], result_to_key: key('t-{event_row_id}') },
            },
            {
                id: 'hyvaksynta', after: ['tilioi'], by: { owner: eh.name }, description: { fi_FI: 'Hyväksyntä', en_US: 'Approval' }, required_to_function: 'none', timeout_min: 5760,
                action: {
                    kind: 'human-input', work: 'approve', about_key: key('l-{event_row_id}'), reviews_key: key('l-{event_row_id}'),
                    question: { header: 'Ostolasku', prompt: 'Hyväksytkö laskun {event_row_id}?', options: [{ id: 'hyvaksy', label: 'Hyväksy' }, { id: 'palauta', label: 'Palauta kirjanpitäjälle' }, { id: 'hylkaa', label: 'Hylkää' }] },
                    answer_to_key: key('p-{event_row_id}'), on_timeout: 'fail',
                    escalate: { after_min: 2880, to: { owner: lead.name } },
                },
            },
            { id: 'maksuun', after: ['hyvaksynta'], agent: 'bot', by: { owner: lead.name }, description: { fi_FI: 'Vie maksuun', en_US: 'Send to payment' }, required_to_function: 'none', timeout_min: 60, when: decided('hyvaksy'), success_signal: there('m-{event_row_id}') },
            {
                id: 'korjaa', after: ['hyvaksynta'], by: { owner: kp.name }, description: { fi_FI: 'Korjaa lasku', en_US: 'Correct the invoice' }, required_to_function: 'none', timeout_min: 2880, when: decided('palauta'),
                action: {
                    kind: 'human-input', work: 'do', about_key: key('l-{event_row_id}'),
                    question: { header: 'Ostolasku', prompt: 'Lasku {event_row_id} palautettiin korjattavaksi. Merkitse, kun se on korjattu.', options: [{ id: 'korjattu', label: 'Korjattu' }] },
                    answer_to_key: key('k-{event_row_id}'), on_timeout: 'fail',
                },
            },
        ],
    };
    const reminder = {
        title: { fi_FI: 'Muistutus erääntyvistä', en_US: 'Reminder of invoices falling due' },
        description: { fi_FI: 'Malli kokoaa listan pian erääntyvistä laskuista, ja talouden esihenkilöt kuittaavat sen.', en_US: 'A model lists the invoices that fall due soon, and the finance supervisors confirm it.' },
        trigger: { kind: 'manual' }, on_step_fail: 'inspect', vars: [], maxCostUsd: 0.2,
        steps: [
            {
                id: 'kokoa', by: { owner: eh.name }, description: { fi_FI: 'Kokoa erääntyvät', en_US: 'List what falls due' }, required_to_function: 'none', timeout_min: 10,
                action: { kind: 'ai', prompt: 'Kirjoita lyhyt muistutus: ostolaskuja erääntyy tällä viikolla.', result_to_key: key('muistutus-{run}') },
            },
            {
                id: 'kuittaa', after: ['kokoa'], by: { group: GROUP_ID }, description: { fi_FI: 'Kuittaa muistutus', en_US: 'Confirm the reminder' }, required_to_function: 'none', timeout_min: 1440,
                action: { kind: 'human-input', work: 'approve', about_key: key('muistutus-{run}'), question: { prompt: 'Lähetetäänkö muistutus?', options: [{ id: 'laheta', label: 'Lähetä' }, { id: 'ei', label: 'Älä lähetä' }] }, answer_to_key: key('kuittaus-{run}') },
            },
        ],
    };
    // The bookkeeper's draft: the reminder's shape, its AI step on the bookkeeper's own account.
    const draft = {
        ...reminder,
        title: { fi_FI: 'Kuukauden täsmäytys', en_US: 'Monthly reconciliation' },
        steps: reminder.steps.map(s => ({ ...s, by: 'owner' in s.by ? { owner: kp.name } : s.by })),
    };
    return { approval, reminder, draft };
}

// ── The demo ───────────────────────────────────────────────────────────────────
async function runTeamWorkflows(ctx: DemoContext): Promise<DemoResult> {
    const [lead, kp, eh] = ctx.owners;
    if (!lead || !kp || !eh) throw new Error('the team-workflows demo needs three owners: a manager, a bookkeeper and a supervisor');
    const api = demoClient(ctx.baseUrl);
    const log = ctx.log;

    // The organism, found by its name among the first owner's organisms.
    const mine = await api.must<{ organisms: Array<{ id: string; name: string; createdBy?: string }> }>(lead, 'GET', `/v1/organisms?member=${encodeURIComponent(lead.name)}`);
    let org = mine.organisms.find(o => o.name === ORG_NAME && o.createdBy === lead.name)?.id ?? '';
    if (org) log(`found the organism "${ORG_NAME}" (${org})`);
    else {
        const made = await api.must<{ organism: { id: string } }>(lead, 'POST', '/v1/organisms', { name: ORG_NAME, description: 'Esimerkkiorganismi työtilan työnkuluille', type: 'team', visibility: 'private' });
        org = made.organism.id;
        log(`made the organism "${ORG_NAME}" (${org})`);
    }

    // The workspace, found by its name.
    const spaces = await api.must<{ workspaces: Array<{ id: string; name: string; archived?: boolean }> }>(lead, 'GET', `/v1/organisms/${org}/workspaces`);
    let ws = spaces.workspaces.find(w => w.name === WS_NAME && !w.archived)?.id ?? '';
    if (ws) log(`found the workspace "${WS_NAME}" (${ws})`);
    else {
        const made = await api.must<{ ws: string }>(lead, 'POST', `/v1/organisms/${org}/workspaces`, {
            name: WS_NAME,
            manifest: { objectTypes: [
                { name: 'lasku', schemaRef: 'schema:laskut@1', namespace: 'laskut', backing: 'memory', writeRole: 'member', mode: 'records' },
                { name: 'saapunut', schemaRef: 'schema:saapuneet@1', namespace: 'saapuneet', backing: 'rows', writeRole: 'member', mode: 'records' },
            ] },
            schemas: { laskut: { type: 'object', properties: {
                id: str, toimittaja: str, summa: str, erapaiva: str, liite: str, tiliointi: str, text: str, maksuera: str, huomio: str,
                picks: { type: 'array', items: str }, pick: str, other: str, by: str, byIsHuman: { type: 'boolean' }, owner: str, answeredAt: str,
            } } },
        });
        ws = made.ws;
        log(`made the workspace "${WS_NAME}" (${ws})`);
    }

    // The bookkeeper and the supervisor: members of the organism, contributors in the workspace.
    const members = await api.must<{ members: Array<{ ghii: string; status: string }> }>(lead, 'GET', `/v1/organisms/${org}/members`);
    const roster = await api.must<{ members: Array<{ owner: string }> }>(lead, 'GET', `/v1/organisms/${org}/workspace-access?ws=${ws}`);
    for (const m of [kp, eh]) {
        if (!members.members.some(x => x.ghii === m.name && x.status === 'active')) {
            await api.must(lead, 'POST', `/v1/organisms/${org}/members`, { ghii: m.name });
            log(`added ${m.name} to the organism`);
        }
        if (!roster.members.some(x => x.owner === m.name)) {
            await api.must(lead, 'POST', `/v1/organisms/${org}/workspace-access/grant`, { ws, grantee: m.name, role: 'contributor' });
            log(`gave ${m.name} the contributor role in "${WS_NAME}"`);
        }
    }

    // The two agents the approval names: the bookkeeper's invoice reader and the manager's payment agent.
    for (const [who, name, capabilities] of [[kp, 'laskubotti', ['memory']], [lead, 'bot', ['memory', 'actions']]] as const) {
        const agents = await api.must<{ agents: Array<{ name: string; owner?: string }> }>(who, 'GET', '/v1/agents');
        if (agents.agents.some(a => a.name === name && (a.owner ?? who.name) === who.name)) continue;
        await api.must(who, 'POST', '/v1/agents', { name, owner: who.name, capabilities: [...capabilities] });
        log(`made ${who.name}'s agent ${name}`);
    }

    // One group made by hand, which the reminder's last step is put to.
    const groups = await api.must<{ groups: Array<{ id: string }> }>(lead, 'GET', `/v1/organisms/${org}/groups`);
    if (!groups.groups.some(g => g.id === GROUP_ID)) {
        await api.must(lead, 'PUT', `/v1/organisms/${org}/groups/${GROUP_ID}`, { name: GROUP_NAME, members: [kp.name, eh.name] });
        log(`made the group "${GROUP_NAME}" (${kp.name}, ${eh.name})`);
    }

    const q = `organism=${org}&ws=${ws}`;
    const defs = definitions(org, ws, lead, kp, eh);
    const readWorkflow = async (who: DemoOwner, id: string) => {
        const r = await api.call<{ installed: unknown; draft: unknown }>(who, 'GET', `/v1/workflows/${id}?${q}`);
        if (r.status === 404) return null;
        if (r.status >= 400) throw new Error(`read workflow ${id}: ${r.status} ${JSON.stringify(r.error)}`);
        return r.data;
    };
    const ensurePublished = async (id: string, def: unknown) => {
        const found = await readWorkflow(lead, id);
        if (found?.installed) { log(`found the published workflow ${id}`); return; }
        await api.must(lead, 'PUT', `/v1/workflows/${id}?${q}`, def);
        await api.must(lead, 'POST', `/v1/workflows/${id}/publish?${q}`);
        log(`saved and published the workflow ${id}`);
    };

    // The approval, and the bookkeeper's consent to the two steps given to them.
    await ensurePublished(APPROVAL, defs.approval);
    const asked = await api.must<{ consents: Array<{ organism: string; ws: string; workflow: string; step: string; state: string }> }>(kp, 'GET', '/v1/workflows/consents');
    for (const c of asked.consents.filter(c => c.organism === org && c.ws === ws && c.workflow === APPROVAL && c.state === 'waiting')) {
        await api.must(kp, 'POST', `/v1/workflows/${APPROVAL}/steps/${c.step}/consent?${q}`, { decision: 'allow' });
        log(`${kp.name} allowed the step ${c.step}`);
    }

    // One run per invoice row. A row whose run exists is not sent again.
    const runsOf = async (id: string) => (await api.must<{ runs: Run[] }>(lead, 'GET', `/v1/workflows/${id}/runs?${q}`)).runs;
    const before = await runsOf(APPROVAL);
    const runFor = (runs: Run[], rowId: string) => runs.find(r => r.vars?.event_row_id === rowId);
    const missing = INVOICES.filter(i => !runFor(before, i.rowId));
    if (missing.length) {
        await api.must(kp, 'POST', `/v1/organisms/${org}/workspace/rows/saapunut?ws=${ws}`, {
            rows: missing.map(i => ({ rowId: i.rowId, body: { toimittaja: i.toimittaja, summa: i.summa, erapaiva: i.erapaiva, liite: `lasku-${i.rowId}.pdf` } })),
        });
        log(`sent ${missing.length} invoice row(s): ${missing.map(i => i.rowId).join(', ')}`);
    }
    const all = missing.length
        ? await waitFor(() => runsOf(APPROVAL), runs => INVOICES.every(i => runFor(runs, i.rowId)), 'a run for every invoice row', 30_000, runs => runs.map(r => r.vars?.event_row_id).join(','))
        : before;

    const ids: Record<string, string> = { organism: org, ws, approval: APPROVAL, reminder: REMINDER, draft: DRAFT, group: GROUP_ID };
    for (const inv of INVOICES) {
        const run = runFor(all, inv.rowId)!;
        const fresh = missing.includes(inv);
        await drive({ api, lead, kp, eh, org, ws, log }, inv, run.runId, fresh);
        ids[inv.goal] = run.runId;
    }

    // The reminder: published, and one run whose AI step waits for the supervisor's consent.
    await ensurePublished(REMINDER, defs.reminder);
    const reminderRuns = await runsOf(REMINDER);
    if (reminderRuns.length) {
        ids.waitingDoer = reminderRuns[0]!.runId;
        log(`found the reminder's run (${reminderRuns[0]!.status})`);
    } else {
        const started = await api.must<{ runId: string }>(lead, 'POST', `/v1/workflows/${REMINDER}/run?${q}`, { mode: 'full', target: 'live' });
        ids.waitingDoer = started.runId;
        await waitFor(() => api.must<Run>(lead, 'GET', `/v1/workflows/${REMINDER}/runs/${started.runId}?${q}`), r => r.steps.kokoa?.state === 'waiting-doer', 'the reminder\'s AI step waiting for its doer', 30_000);
        log(`started the reminder; its AI step waits for ${eh.name} to allow it`);
    }

    // The bookkeeper's draft, which waits for a manager to publish it.
    const draft = await readWorkflow(kp, DRAFT);
    if (draft?.draft || draft?.installed) log(`found the draft ${DRAFT}`);
    else {
        await api.must(kp, 'PUT', `/v1/workflows/${DRAFT}?${q}`, defs.draft);
        log(`${kp.name} saved the draft ${DRAFT}`);
    }

    const page = `${ctx.baseUrl}/v1/profile?tab=workflows&org=${encodeURIComponent(org)}&ws=${encodeURIComponent(ws)}`;
    return {
        ids,
        open: [
            { what: 'the workspace\'s workflows: three invoice runs, the reminder waiting for its doer, the draft', url: page, signIn: lead.name },
            { what: 'the bookkeeper\'s view: the draft and the consents given', url: page, signIn: kp.name },
            { what: 'the supervisor\'s view: invoice 2026-1187 to approve and the reminder to allow', url: `${ctx.baseUrl}/v1/profile?tab=workflows`, signIn: eh.name },
        ],
    };
}

// ── Taking one run to its state ────────────────────────────────────────────────
interface DriveCtx {
    api: ReturnType<typeof demoClient>;
    lead: DemoOwner; kp: DemoOwner; eh: DemoOwner;
    org: string; ws: string;
    log: (line: string) => void;
}

const reached = (goal: Goal, r: Run): boolean => goal === 'waiting'
    ? r.steps.hyvaksynta?.state === 'waiting-human'
    : r.status === goal;

/**
 * Act on whatever the run waits for until it reaches its goal: the invoice reader's task, the
 * supervisor's answer, the correction, the payment agent's task. A run found from an earlier time
 * that ended elsewhere (a person answered it by hand) is reported and left; a fresh one that ends
 * elsewhere is an error.
 */
async function drive(d: DriveCtx, inv: (typeof INVOICES)[number], runId: string, fresh: boolean): Promise<void> {
    const { api, lead, kp, eh, org, ws, log } = d;
    const q = `organism=${org}&ws=${ws}`;
    const done = new Set<string>();
    const until = Date.now() + 90_000;
    for (;;) {
        const r = await api.must<Run>(lead, 'GET', `/v1/workflows/${APPROVAL}/runs/${runId}?${q}`);
        if (reached(inv.goal, r)) {
            log(`invoice ${inv.rowId}: ${fresh ? 'taken to' : 'found at'} ${inv.goal === 'waiting' ? 'waiting for the supervisor' : r.status}`);
            return;
        }
        const s = r.steps;
        if (s.lue?.state === 'dispatched' && !done.has('lue')) {
            await api.must(kp, 'POST', `/v1/organisms/${org}/workspace/records/publish`, { ws, namespace: 'laskut', records: [{ id: `l-${inv.rowId}`, value: { toimittaja: inv.toimittaja, summa: inv.summa, erapaiva: inv.erapaiva, liite: `lasku-${inv.rowId}.pdf` } }] });
            await api.must(kp, 'POST', `/v1/agents/laskubotti/tasks/${s.lue.taskIds![0]}/complete`, { message: 'luettu' });
            done.add('lue');
        } else if (['output-red', 'timed-out', 'failed'].includes(s.tilioi?.state ?? '')) {
            throw new Error(`invoice ${inv.rowId}: the posting proposal (an AI step on ${kp.name}'s account) ended ${s.tilioi!.state}; does that account have a model?`);
        } else if (s.hyvaksynta?.state === 'waiting-human' && inv.goal !== 'waiting' && !done.has('hyvaksynta')) {
            const pick = inv.goal === 'partial' ? { picks: ['hyvaksy'] } : { picks: ['palauta'], other: 'Viitenumero puuttuu' };
            await api.must(eh, 'POST', `/v1/workflows/${APPROVAL}/runs/${runId}/steps/hyvaksynta/answer?${q}`, pick);
            done.add('hyvaksynta');
        } else if (s.korjaa?.state === 'waiting-human' && !done.has('korjaa')) {
            await api.must(kp, 'POST', `/v1/workflows/${APPROVAL}/runs/${runId}/steps/korjaa/answer?${q}`, { picks: ['korjattu'] });
            done.add('korjaa');
        } else if (s.maksuun?.state === 'dispatched' && !done.has('maksuun')) {
            // The payment agent finishes without the payment record, so its step is red and the run stops short.
            await api.must(lead, 'POST', `/v1/agents/bot/tasks/${s.maksuun.taskIds![0]}/complete`, { message: 'pankkiyhteys hylkäsi kirjautumisen' });
            done.add('maksuun');
        } else if (TERMINAL.has(r.status)) {
            const states = Object.entries(s).map(([k, v]) => `${k}:${v.state}`).join(' ');
            if (fresh) throw new Error(`invoice ${inv.rowId}: the run ended ${r.status}, not ${inv.goal} (${states})`);
            log(`invoice ${inv.rowId}: left as it is, the run ended ${r.status} (${states})`);
            return;
        }
        if (Date.now() > until) throw new Error(`invoice ${inv.rowId}: the run did not reach ${inv.goal} within 90 s: ${r.status} ${JSON.stringify(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.state])))}`);
        await sleep(250);
    }
}

export const teamWorkflowsDemo: SandboxDemo = {
    name: 'team-workflows',
    summary: 'an organism with a workspace, three members, a five-step invoice approval with runs in three states, a workflow waiting for its doer, a draft and a group',
    run: runTeamWorkflows,
};
