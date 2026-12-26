/**
 * @file test/helpers/stranger/kinds-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds of area "work": companies, teams, tasks, workflows, schedules, forms, agents and the other things people work with.
 *   Asked by test/e2e-stranger-work.ts. What a route or a tool of the area answers for is in
 *   security/stranger-questions/work.json when no kind asks it.
 *   Here: companies and teams. kinds-work-2.ts has workflows, schedules, receivers, tracked responses, work
 *   requests, rules and forms; kinds-work-3.ts what an account's agents hold and the closed things a call names in a field.
 * @structure companyKinds · teamKinds · workKinds
 * @usage await askKinds(w, workKinds);
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { randomUUID } from 'node:crypto';
import { pick, type Kind } from './kind.js';
import { CLOSED, makeOrganism } from './kinds-core.js';
import { flowKinds } from './kinds-work-2.js';
import { agentKinds, namedKinds } from './kinds-work-3.js';
import type { World } from './world.js';

const memo = (w: World, name: string): string => w.memo.get(name) ?? 'none';

/** A company of alice's with every part: a page, its own mail server, an e-invoice account and public facts that the node does not serve. */
async function makeCompany(w: World): Promise<string> {
    const org = await makeOrganism(w, `Company people ${w.word}`, CLOSED);
    const { company } = await w.post('/v1/companies', w.alice.token, {
        name: `Closed company ${w.word}`, slug: `closed-co-${w.S}`, description: w.word, street_address: w.word, city: w.word, organism_id: org,
    });
    const at = `/v1/companies/${company.id}`;
    await w.post(`${at}/portfolio`, w.alice.token, { html: `<!doctype html><title>t</title><p>${w.word}</p>` }, 'PUT');
    // The page opens for the members of a closed organism, so the address serves nobody else.
    await w.post(`${at}/front-page`, w.alice.token, { access: `organism:${org}` }, 'PUT');
    await w.post(`${at}/smtp`, w.alice.token, { host: '127.0.0.1', port: 1, secure: false, username: w.word, password: w.word, from_address: `${w.word}@example.com`, from_name: w.word }, 'PUT');
    await w.post(`${at}/einvoice-account`, w.alice.token, { account_id: `acc-${w.S}`, key: w.word }, 'PUT');
    w.memo.set('companyOrg', org);
    w.memo.set('company', company.id);
    return company.id;
}

const companyKinds: Kind[] = [
    {
        name: 'company',
        make: async (w) => ({ real: await makeCompany(w), made: randomUUID() }),
        under: (p) => p.startsWith('/v1/companies/{id}'),
        params: (_w, id) => ({ id, bookingId: 'bk-none', sid: 'sg-none' }),
        fill: (w) => ({
            'PUT /v1/companies/{id}/front-page': { body: { access: `organism:${memo(w, 'companyOrg')}` } },
            'PUT /v1/companies/{id}/smtp': { body: { host: '127.0.0.1', port: 1, from_address: 'someone@example.com' } },
        }),
        args: (_w, props, id, tool) => (tool.includes('company') ? pick(props, id, ['company_id', 'ai_act']) : null),
        read: (_w, id) => `/v1/companies/${id}`,
        designed: [
            {
                what: /: POST \/v1\/companies\/\{id\}\/open$/,
                why: 'routes/page-open.ts: the page is opened for one organism\'s members, and a signed-in person whom the page does not open for is told so.',
            },
            {
                what: /: GET \/v1\/companies\/\{id\}\/access-request$/,
                why: 'routes/companies.ts: "a person the front page refuses because it is opened to one organism\'s members asks that organism\'s owners for access". This is the state of their own request.',
            },
            {
                what: /: POST \/v1\/companies\/\{id\}\/access-request$/,
                why: 'routes/access-request.ts: it files the join request which the organism\'s owners decide. "The answer names no organism and no request id."',
            },
        ],
    },
];

/** A team of alice's, made the way an AI makes one, and its organism's id. */
async function makeTeam(w: World, name: string): Promise<string> {
    const { teams } = await w.post('/v1/teams/setup', w.alice.token, { dry_run: false, teams: [{ name, language: 'en', members: [] }] });
    return teams[0].organism_id;
}

const teamKinds: Kind[] = [
    {
        // One team in the middle: it belongs to a unit, a team belongs to it, and another team sent it work.
        name: 'team',
        make: async (w) => {
            const at = (id: string) => `/v1/teams/${id}`;
            const [team, unit, part] = [await makeTeam(w, `Closed team ${w.word}`), await makeTeam(w, `Closed unit ${w.word}`), await makeTeam(w, `Closed part ${w.word}`)];
            const write = async (org: string, items: unknown[]): Promise<string[]> =>
                (await w.post(`${at(org)}/proposals`, w.alice.token, { items, accept: true })).written.map((x: any) => x.record);
            const [decision, , toShare] = await write(team, [{ kind: 'decision', title: `Closed decision ${w.word}` }, { kind: 'blocker', title: w.word }, { kind: 'decision', title: `Another ${w.word}` }]);
            const [blocker, matter] = await write(part, [{ kind: 'blocker', title: `Closed blocker ${w.word}` }, { kind: 'open', title: `Closed matter ${w.word}` }]);
            const [unitDecision] = await write(unit, [{ kind: 'decision', title: `Unit decision ${w.word}` }]);
            for (const [below, above] of [[part, team], [team, unit]]) {
                await w.post(`${at(below!)}/unit`, w.alice.token, { unit: above });
                await w.post(`${at(above!)}/unit/teams/${below}`, w.alice.token, { accept: true });
            }
            await w.post(`${at(unit)}/unit/for-teams`, w.alice.token, { decision: unitDecision, on: true });
            const { intake } = await w.post(`${at(team)}/handovers/intake`, w.alice.token, { on: true, takes: w.word, terms: [`Term ${w.word}`] });
            const sent = await w.post(`${at(part)}/handovers`, w.alice.token, {
                to: team, item: matter, text: w.word, checks: intake.terms.map((t: any) => ({ term: t.id, state: 'met', basis: w.word })),
            });
            const { proposed } = await w.post(`${at(team)}/proposals`, w.alice.token, { items: [{ kind: 'open', title: `One ${w.word}` }, { kind: 'open', title: `Two ${w.word}` }] });
            for (const [k, v] of Object.entries({ team, unit, part, decision, toShare, blocker, unitDecision, handover: sent.id, first: proposed[0].id, second: proposed[1].id })) w.memo.set(`team.${k}`, v as string);
            return { real: team, made: randomUUID() };
        },
        under: (p) => p.startsWith('/v1/teams/{id}') || p === '/v1/teams/status',
        params: (w, id) => ({ id, team: memo(w, 'team.part'), decision: memo(w, 'team.decision'), handover: memo(w, 'team.handover') }),
        query: (_w, id) => ({ organism_id: id }),
        fill: (w) => ({
            'GET /v1/teams/{id}/handovers': { query: {} },
            'POST /v1/teams/{id}/paste': { body: { text: `Decision: ${w.S}`, dry_run: true } },
            'POST /v1/teams/{id}/proposals/accept': { body: { ids: [memo(w, 'team.first')] } },
            'POST /v1/teams/{id}/proposals/dismiss': { body: { ids: [memo(w, 'team.second')] } },
            'POST /v1/teams/{id}/tools': { body: { action: 'add', app: `${w.alice.name}/none.html` } },
            'POST /v1/teams/{id}/unit': { body: { unit: memo(w, 'team.unit') } },
            'POST /v1/teams/{id}/unit/blockers': { body: { team: memo(w, 'team.part'), item: memo(w, 'team.blocker') } },
            'POST /v1/teams/{id}/unit/for-teams': { body: { decision: memo(w, 'team.decision'), on: true } },
            'POST /v1/teams/{id}/unit/decisions/{decision}': { params: { decision: memo(w, 'team.unitDecision') }, body: { adopt: true } },
            'POST /v1/teams/{id}/handovers': { body: { to: memo(w, 'team.part'), title: 'Work', checks: [] } },
            'POST /v1/teams/{id}/handovers/{handover}': { body: { action: 'take' } },
            'POST /v1/teams/{id}/decisions/{decision}/share': { params: { decision: memo(w, 'team.toShare') }, body: { to: [memo(w, 'team.unit')], dry_run: true } },
        }),
        args: (_w, props, id, tool) => (tool.includes('team') ? pick(props, id, ['organism_id']) : null),
        read: (_w, id) => `/v1/teams/${id}/unit`,
    },
];

/** The two calls that knock on another team's door by its address: the other side decides, so the ask has to find it. */
const askedByAddress = 'services/team/unit-links.ts: "TWO LEADS AGREE. The team\'s lead asks and chooses what the team shows there; the unit\'s lead accepts." The ask names the unit by the address its lead gave, and "a unit that is not the caller\'s own team keeps its name to itself until its lead has accepted".';
const sentByAddress = 'services/team/handovers.ts: "Work goes from one team to another without a gap. The receiving team writes its TERMS". A lead turns on that the team takes work in, and gives its address to whoever sends.';

const termsByAddress = 'services/team/handover-view.ts: "What another team takes in and on which terms, for somebody about to send it work." A lead turned the intake on and wrote the terms for the ones who send.';
const ownAskBack = 'services/team/unit-links.ts: leaving takes back what the caller\'s own team asked. The answer says whether there was an ask of that team, and the ask was the caller\'s own.';

/**
 * The strangers lead a team together with alice and name her closed team as the other side of a call. They
 * know her from then on, so a suite asks these after everything else.
 */
export const otherSideKinds: Kind[] = [
    {
        name: 'other side of a shared team', inPublic: true,
        make: async (w) => {
            const shared = await makeTeam(w, `Shared team ${w.S}`);
            for (const who of [w.bob, w.carol]) {
                await w.post(`/v1/organisms/${shared}/invitations`, w.alice.token, { invitee: who.name });
                await w.post(`/v1/organisms/${shared}/invitations/accept`, who.token, {});
                await w.post(`/v1/organisms/${shared}/owners`, w.alice.token, { ghii: who.name });
            }
            const { written } = await w.post(`/v1/teams/${shared}/proposals`, w.alice.token, { items: [{ kind: 'decision', title: `Shared decision ${w.S}` }], accept: true });
            w.memo.set('shared.team', shared);
            w.memo.set('shared.decision', written[0].record);
            return { real: memo(w, 'team.team'), made: randomUUID() };
        },
        under: (p, m) => m === 'post' && ['/v1/teams/{id}/unit', '/v1/teams/{id}/handovers', '/v1/teams/{id}/decisions/{decision}/share'].includes(p),
        params: (w) => ({ id: memo(w, 'shared.team'), decision: memo(w, 'shared.decision') }),
        fill: (_w, id) => ({
            'POST /v1/teams/{id}/unit': { body: { unit: id } },
            'POST /v1/teams/{id}/handovers': { body: { to: id, title: 'Work', text: 'A piece of work.', checks: [] } },
            'POST /v1/teams/{id}/decisions/{decision}/share': { body: { to: [id], dry_run: true } },
        }),
        args: (w, props, id, tool) => {
            const at = { organism_id: memo(w, 'shared.team') };
            if (tool === 'aimeat_team_decision_share') return { ...at, decision: memo(w, 'shared.decision'), to: [id], dry_run: true };
            if (tool === 'aimeat_team_unit') return { ...at, unit: id, team: id };
            return tool === 'aimeat_team_handover' ? { ...at, to: id, title: 'Work', text: 'A piece of work.', checks: [] } : null;
        },
        read: (_w, id) => `/v1/teams/${id}/handovers`,
        designed: [
            { what: /: (POST \/v1\/teams\/\{id\}\/unit|aimeat_team_unit ask)$/, why: askedByAddress },
            { what: /: (POST \/v1\/teams\/\{id\}\/handovers|aimeat_team_handover send)$/, why: sentByAddress },
            { what: /: aimeat_team_handover read$/, why: termsByAddress },
            { what: /: aimeat_team_unit leave$/, why: ownAskBack },
        ],
    },
];

export const workKinds: Kind[] = [...companyKinds, ...teamKinds, ...otherSideKinds, ...flowKinds, ...agentKinds, ...namedKinds];
