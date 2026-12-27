/**
 * @file src/services/surface-layout/internal/blocks-home.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every block a member's home can be built from, and the onboarding home's step
 *   machine. Read against public/views/home/index.js, which is the page these describe.
 *
 *   NOTHING HERE IS FIXED CHROME. The nameplate and the trust line are blocks like the rest,
 *   because the operator was given the whole page. The trust line carries this node's AI-labelling
 *   and data-ownership statement, so an operator removing it is removing that — their call, made on
 *   purpose, not by accident. Nobody is locked out either way: the SPA header's role-gated links are
 *   not configurable and are always there.
 *
 *   THE WAY INTO SETTINGS IS THE NAMEPLATE'S, and there is no separate block for it. There was one
 *   for a moment, and driving the page in a browser showed it for what it was: a second Settings
 *   button under a page that already had one on the nameplate. One control, one place.
 *
 *   THE STEP MACHINE IS ONE BLOCK. `home.steps` is the onboarding funnel, and its inside is not
 *   open for arranging: branch B moves the agent step from second to third, the dimmed steps are
 *   numbered by position, and the write-once funnel markers are set inside those components. An
 *   operator may drop it or put their own words above it. Reordering its insides is not a thing
 *   the schema can express, which is the point.
 *
 *   liveDomains ARE REAL DOMAIN STRINGS, checked against what emitChange() actually publishes.
 *   An invented one would simply never fire and the block would look stale for reasons nobody
 *   could find.
 * @structure HOME_BLOCKS
 * @usage
 *   import { HOME_BLOCKS } from './blocks-home.js';
 * @version-history
 *   2026-12-13 — home.package-start: where each package installed for the person starts, on both homes.
 *   2026-12-02 — home.waiting is offered on the onboarding home too, where it draws only when something
 *     waits, and re-reads on a change to an agent's task (`agent-tasks`).
 *   2026-11-25 — home.waiting: everything that waits for the person, in one list (GET /v1/home/waiting).
 *   2026-11-14 — home.teams ("Your teams", team setup T15) on both homes.
 *   2026-11-14 — home.ask ("Who knows?", Ask someone who knows; shown when help.enabled is on), and
 *     home.your-turn's helpFirst: questions first among the waiting threads.
 *   2026-10-11 — The word a person reads for a connector is "computer" (laptop, server, cloud, AIMEAT instance), never "machine" (Jouni, 2026-10-11).
 *   v1.4.0 — 2026-10-10 — home.agents: a new agent from one sentence, the proposals that wait, the
 *     agents at work and their machines.
 *   v1.3.0 — 2026-09-15 — home.own-aimeat: a demo site's card pointing at the store, added by the
 *     operator and never part of a built-in home.
 *   2026-09-09: Home journey starts with a connected AI; useful prompts and account settings are within reach.
 *   v1.2.0 — 2026-08-27 — home.chat-door is offered on the onboarding home as well, replacing the
 *     chat as a new account's landing page.
 *   v1.1.0 — 2026-08-27 — home.mcp-connect: the short way into an MCP connection, on the home of
 *     an account that has none. It gates on the connection record itself rather than on a step
 *     someone ticked, so it cannot stay up after the thing it asks for has happened.
 *   v1.0.0 — 2026-08-26 — Initial: the blocks of today's finished home and the onboarding step
 *     machine, derived from views/home/index.js:263-295 and status-parts.js.
 */
import type { SurfaceBlockDef } from '../registry-types.js';

export const HOME_BLOCKS: readonly SurfaceBlockDef[] = [
    {
        id: 'home.nameplate',
        surfaces: ['home', 'home-onboarding'],
        presence: { kind: 'always' },
        localeStem: 'home.identityHint',
        liveDomains: ['ghii'],
        props: {},
        maxPerSurface: 1,
        summary: 'Who the person is: their picture, their name, and the link to their settings.',
    },
    {
        // Everything that waits for the person, in one list, first on the page (GET /v1/home/waiting,
        // the same answer an AI reads with aimeat_home_waiting). It keeps its place on a quiet day
        // and says that nothing waits, so the page's first content block never moves.
        id: 'home.waiting',
        surfaces: ['home', 'home-onboarding'],
        presence: { kind: 'always' },
        localeStem: 'home.waiting',
        liveDomains: ['agents', 'agent-tasks', 'messages', 'help', 'organisms', 'memory', 'open-items', 'work'],
        props: {
            max: {
                type: 'number',
                default: 12,
                min: 1,
                max: 50,
                description: 'How many waiting things to name before the rest are counted.',
            },
        },
        maxPerSurface: 1,
        summary: 'Everything that waits for them, in one list: decisions, answers and counts to open.',
    },
    {
        // Where each package installed for the person starts: the app its install names as its
        // start (GET /v1/home/state `packageStarts`, services/home/internal/package-starts.ts). It draws
        // nothing on a home with no such install, which is every home the store did not sell.
        id: 'home.package-start',
        surfaces: ['home', 'home-onboarding'],
        presence: { kind: 'always' },
        localeStem: 'home.packageStart',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'The app each package installed for them starts in, with a button that opens it.',
    },
    {
        // Present on every node and absent from almost every page: it draws only while nothing has
        // ever connected over MCP, and the person reaches this home through a browser, so the one
        // thing missing is the road they came here to build. It disappears the moment any AI opens
        // a session, and nothing has to be marked done for that to happen.
        id: 'home.mcp-connect',
        surfaces: ['home'],
        presence: { kind: 'always' },
        localeStem: 'mcpInstall.homeTitle',
        liveDomains: ['instances'],
        props: {},
        maxPerSurface: 1,
        summary: 'The one-click links and config files that attach an AI to this node. Absent once one is connected.',
    },
    {
        id: 'home.mat',
        surfaces: ['home'],
        presence: { kind: 'always' },
        localeStem: 'home.webpage',
        liveDomains: ['portfolio'],
        props: {},
        maxPerSurface: 1,
        summary: 'One line linking the web page their AI made for them. Absent until they have one.',
    },
    {
        id: 'home.mailbox',
        surfaces: ['home'],
        presence: { kind: 'always' },
        localeStem: 'home.mail',
        liveDomains: ['messages'],
        props: {},
        maxPerSurface: 1,
        summary: 'Whether anything unread is waiting, and how much.',
    },
    {
        id: 'home.your-turn',
        surfaces: ['home'],
        presence: { kind: 'always' },
        localeStem: 'home.turn',
        liveDomains: ['messages'],
        props: {
            max: {
                type: 'number',
                default: 5,
                min: 1,
                max: 20,
                description: 'How many waiting threads to name before the rest are counted.',
            },
            helpFirst: {
                type: 'boolean',
                default: true,
                description: 'Questions from Ask someone who knows come first among the waiting threads.',
            },
        },
        maxPerSurface: 1,
        summary: 'Which conversations are waiting on an answer from them.',
    },
    {
        // Team setup T15: one line per team the person is in. It draws nothing for a person in no team.
        id: 'home.teams',
        surfaces: ['home', 'home-onboarding'],
        presence: { kind: 'always' },
        localeStem: 'home.teams',
        liveDomains: ['organisms', 'memory'],
        props: {},
        maxPerSurface: 1,
        summary: 'The teams they are in: what waits for them, new decisions, open matters and whether their own AI is connected.',
    },
    {
        // Ask someone who knows (services/help/): only where the operator has it on.
        id: 'home.ask',
        surfaces: ['home', 'home-onboarding'],
        presence: { kind: 'config', configKey: 'helpEnabled' },
        localeStem: 'home.ask',
        liveDomains: ['help'],
        props: {
            placeholder: {
                type: 'string',
                maxLength: 200,
                description: 'The example in the question field, in the members\' language. Empty uses the built-in one.',
            },
            showMine: {
                type: 'boolean',
                default: true,
                description: 'Show where the member\'s own questions stand, and how many wait for their answer.',
            },
            showHelper: {
                type: 'boolean',
                default: true,
                description: 'Show the member\'s helper topics and weekly limit, or that they do not take questions.',
            },
            copyPrompt: {
                type: 'boolean',
                default: true,
                description: 'Offer a prompt to copy, for an AI that is not connected to this node.',
            },
        },
        maxPerSurface: 1,
        summary: 'Who knows? A field where a member asks a question; the node shows a kept answer and who could answer before anything is sent. Shown when Ask someone who knows is on.',
    },
    {
        id: 'home.chat-door',
        // On the onboarding home too: a new account used to be sent straight into the chat because
        // it is the one place a person with nothing connected can act. The steps and the chat door
        // side by side keep that without putting anyone in the chat who did not ask for it.
        surfaces: ['home', 'home-onboarding'],
        presence: { kind: 'always' },
        localeStem: 'home.chatDoor',
        liveDomains: ['chat', 'instances'],
        props: {},
        maxPerSurface: 1,
        summary: 'Choose useful work for a connected AI, copy its prompt and see the result. Also works without the built-in chat.',
    },
    {
        id: 'home.fleet',
        surfaces: ['home'],
        presence: { kind: 'always' },
        localeStem: 'home.fleet',
        liveDomains: ['agents'],
        props: {},
        maxPerSurface: 1,
        summary: 'How many of their agents are online and whether any of them is in trouble.',
    },
    {
        // The account in one line of five figures (computers, agents, apps, knowledge, offerings),
        // what has gone quiet, and the way to the Overview page. It reads GET /v1/overview with a
        // small limit; the totals are the whole account's. It renders nothing for an account with
        // no agent, computer or app, which has the guided steps instead.
        id: 'home.overview',
        surfaces: ['home'],
        presence: { kind: 'always' },
        localeStem: 'home.overview.block',
        liveDomains: ['agents', 'agent-tasks', 'apps', 'organisms'],
        props: {},
        maxPerSurface: 1,
        summary: 'The account at a glance: computers, agents, apps, knowledge and offerings, what has gone quiet, and the link to the Overview.',
    },
    {
        // Where a person makes an agent from one sentence and sees the ones at work. It reads
        // GET /v1/home/agents: proposals that wait for them, workers, and the machines they run on.
        id: 'home.agents',
        surfaces: ['home'],
        presence: { kind: 'always' },
        localeStem: 'home.agents',
        liveDomains: ['agents', 'open-items', 'scheduler'],
        props: {
            max: {
                type: 'number',
                default: 5,
                min: 1,
                max: 20,
                description: 'How many agents at work to name before the rest are counted.',
            },
        },
        maxPerSurface: 1,
        summary: 'One field that makes a new agent from a sentence, the proposals waiting for them, their agents at work and the computers those run on.',
    },
    {
        id: 'home.things',
        surfaces: ['home'],
        presence: { kind: 'always' },
        localeStem: 'home.things',
        liveDomains: ['memory', 'files', 'organisms', 'apps'],
        props: {
            rows: {
                type: 'string[]',
                values: ['assets', 'organisms', 'knowledge', 'apps'],
                default: ['assets', 'organisms', 'knowledge', 'apps'],
                maxItems: 4,
                description: 'Which named rows this band shows, in this order. Leave one out and it is gone.',
            },
        },
        maxPerSurface: 1,
        summary: 'What they have made: counts, the spaces they share, their knowledge packages, their apps.',
    },
    {
        id: 'home.playbooks',
        surfaces: ['home'],
        presence: { kind: 'always' },
        localeStem: 'home.playbooks',
        liveDomains: ['config'],
        props: {
            tourUrl: {
                type: 'string',
                maxLength: 300,
                default: '',
                description: 'Address of a guided tour offered beside the playbooks. Empty means no tour is offered.',
            },
        },
        maxPerSurface: 1,
        summary: 'Named outcomes they can set up, each with its steps and the prompt that runs them.',
    },
    {
        id: 'home.achievements',
        surfaces: ['home'],
        presence: { kind: 'always' },
        localeStem: 'home.ach',
        liveDomains: ['memory', 'agents', 'organisms'],
        props: {},
        maxPerSurface: 1,
        summary: 'What they have tried here so far, as a strip of small marks.',
    },
    {
        id: 'home.feed',
        surfaces: ['home', 'home-onboarding'],
        presence: { kind: 'always' },
        localeStem: 'home.feed',
        liveDomains: ['home'],
        props: {
            limit: {
                type: 'number',
                default: 6,
                min: 1,
                max: 30,
                description: 'How many things that happened are listed before the link to everything.',
            },
        },
        maxPerSurface: 1,
        summary: 'What has happened on this account lately, newest first.',
    },
    {
        id: 'home.open-items',
        surfaces: ['home'],
        presence: { kind: 'always' },
        localeStem: 'openItems',
        liveDomains: ['agent-tasks', 'work'],
        props: {
            maxAgeDays: {
                type: 'number',
                default: 7,
                min: 1,
                max: 90,
                description: 'How old an unfinished item may be before it stops being listed.',
            },
        },
        maxPerSurface: 1,
        summary: 'What they meant to do here and have not finished.',
    },
    {
        id: 'home.install-cta',
        surfaces: ['home', 'home-onboarding'],
        presence: { kind: 'always' },
        localeStem: 'install',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'An offer to install this as an app on their device. Only ever shown when the browser offers it.',
    },
    {
        // A demo site's one prompt to buy (2026-09-15): this site is a showroom, and the person's own
        // AIMEAT is in the store. Offered only where there is a store (the same gate as the front
        // page's store block), and deliberately absent from both built-in homes, against the
        // registry's usual rule: a node that sells something is not automatically a demo, and the
        // operator of a real installation must never find its members being told to buy elsewhere.
        // The operator of the demo adds it in Admin > Front page.
        id: 'home.own-aimeat',
        surfaces: ['home', 'home-onboarding'],
        presence: { kind: 'config', configKey: 'storeEnabled' },
        localeStem: 'home.ownAimeat',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'Tells the person this site is a demo and links to the store where they can get their own AIMEAT. Not on the page until you add it, and offered only when this site has a store set up (AIMEAT_SITE_STORE_URL).',
    },
    {
        id: 'home.trust',
        surfaces: ['home', 'home-onboarding'],
        presence: { kind: 'always' },
        localeStem: 'home.trust',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'How this node labels what a model wrote, and who owns the data. Removing it removes that statement.',
    },
    {
        id: 'home.steps',
        surfaces: ['home-onboarding'],
        presence: { kind: 'always' },
        localeStem: 'home.step1',
        liveDomains: ['agents', 'portfolio', 'agent-onboarding'],
        props: {},
        maxPerSurface: 1,
        summary: 'The setup path a new person completes before the account does anything. Its own order is not arrangeable.',
    },
];
