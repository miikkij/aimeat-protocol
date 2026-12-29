/**
 * @file src/services/surface-layout/internal/blocks-portal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every block the node's public front page can be built from. Read against
 *   public/views/landing.js, which is the page these describe, and its siblings landing-doors.js,
 *   landing-builder.js and landing-wall.js, which hold the components.
 *
 *   THE RAW TEMPLATE IS NOT ONE OF THESE, AND MUST NOT BECOME ONE. An operator who has uploaded a
 *   whole HTML document still wins over any layout, unchanged. That template is the one place on
 *   this platform where operator-authored markup runs with a CSP nonce, and folding it into a block
 *   would carry that into a page composed from parts nobody read as a whole. Converting a template
 *   to blocks is a decision an operator makes by hand, never an automatic migration: there is no
 *   honest way to turn arbitrary HTML into a block list.
 *
 *   `portal.text` AND `portal.board` REPLACE TAGS WITH BLOCKS. Both were {{memory:portal/x}} and
 *   {{board:slug}} written into a template by hand. As blocks they carry props the admin form can
 *   draw and the AI prompt can describe, which a string inside a document cannot.
 * @structure PORTAL_BLOCKS
 * @usage
 *   import { PORTAL_BLOCKS } from './blocks-portal.js';
 *   THE SUMMARY HAS A TRANSLATION BESIDE IT. `summary` here is the English every node sends and the
 *   AI prompt is generated from; the operator's page prefers locales/<lang> surface.blocks.<id>.summary
 *   and falls back to this one. A new block, or a rewritten sentence, moves both: the locale key is
 *   what a Finnish operator actually reads.
 * @version-history
 *   2026-11-15 - The block summaries and prop descriptions say option, link, the public app list and the
 *     full-width picture, in place of doors, the wall and the showroom picture.
 *   2026-11-15 - portal.welcome-door's summary names the three ways to start, as en.json does.
 *   2026-09-29 - portal.frame-signage shows only when the node names a signage screen
 *     (signageEnabled); its addresses default to the node's own settings, not aimeat.io's.
 *   2026-09-17 - TARGET-078: describe the expanded ownership block.
 *   v1.3.0 — 2026-09-14 — Seven portal.frame-* blocks: the front page as the message frame says it
 *     (TARGET-075). The showroom blocks are untouched.
 *   v1.2.0 — 2026-09-12 — The summaries an operator reads say what the part is, in plain words.
 *     Eleven of them described the part the way the front page pitches itself ("Loved the demo?
 *     Take one home", "Safe is a list, not a word"), which reads as a slogan rather than as an
 *     answer to "what is this row". The blocks, their ids and their props are unchanged; only the
 *     sentence the admin page and the AI prompt print. The operator-facing LABELS move with them,
 *     in locales/en|fi|es surface.blocks.portal.*.
 *   v1.1.0 — 2026-08-28 — The showroom: six blocks for the front page as a demo floor for the
 *     store (showroom-hero, wall-intro, store, trust, rooms, close). portal.store is the first
 *     portal block gated on config: it exists only when the node has a store to send people to.
 *   v1.0.0 — 2026-08-26 — Initial: the sections of today's landing page, derived from
 *     views/landing.js and its three siblings.
 */
import type { SurfaceBlockDef } from '../registry-types.js';

export const PORTAL_BLOCKS: readonly SurfaceBlockDef[] = [
    {
        id: 'portal.welcome-door',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'welcomeDoor',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'What this server is in one sentence, and three ways to start: let your AI register you, create an account, or sign in.',
    },
    {
        id: 'portal.pitch',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.pitch',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'One line saying what this server is, above everything that asks the visitor to do something.',
    },
    {
        id: 'portal.wish',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.wish',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'One field where a visitor says what they need, and is taken to a chat that starts on it.',
    },
    {
        id: 'portal.build-invite',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.invite',
        liveDomains: ['templates', 'packages'],
        props: {
            openByDefault: {
                type: 'boolean',
                default: false,
                description: 'Whether the builder starts open. Measured behaviour says shut: an open generator on the front page held nobody.',
            },
        },
        maxPerSurface: 1,
        summary: 'The app generator, folded: describe an idea, get a prompt to paste into any AI chat.',
    },
    {
        id: 'portal.connect-invite',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.connect',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'The second option: connect the AI they already use, and run all of this from that chat.',
    },
    {
        id: 'portal.changelog',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.log',
        liveDomains: ['site'],
        props: {},
        maxPerSurface: 1,
        summary: 'The newest entries from this server\'s change log, folded to one line.',
    },
    {
        id: 'portal.gallery',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.wall',
        liveDomains: ['apps'],
        props: {
            firstPage: {
                type: 'number',
                default: 12,
                min: 3,
                max: 60,
                description: 'How many apps the public app list shows before the button that reveals the rest.',
            },
            sort: {
                type: 'enum',
                values: ['newest', 'popular'],
                default: 'newest',
                description: 'Which order the public app list opens in. Newest says the place is alive; most-opened says what is good.',
            },
        },
        maxPerSurface: 1,
        summary: 'Every app people have published here, with a search box and a sort order.',
    },
    {
        id: 'portal.totals',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.totals',
        liveDomains: ['apps', 'organisms', 'agents'],
        props: {},
        maxPerSurface: 1,
        summary: 'How many apps, spaces and agents this server has.',
    },
    {
        id: 'portal.hero',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.hero',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'Asks whether the visitor wants to own this or rent it, and offers three ways to answer.',
    },
    {
        id: 'portal.agent-prompt',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.agentPrompt',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'A copyable prompt for building a local agent fleet. The tinkerer path.',
    },
    {
        id: 'portal.ask-ai',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.askAi',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'A prompt that asks their own AI what this is and whether it is for them.',
    },
    {
        id: 'portal.stats',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.stats',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'What this server did today, and the line offering the same to the visitor.',
    },
    {
        id: 'portal.transparency',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.trans',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'One line on how this server marks what a model wrote, and a link to the page that states it properly.',
    },
    {
        id: 'portal.text',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'surface.portalText',
        liveDomains: ['site'],
        props: {
            key: {
                type: 'string',
                maxLength: 200,
                description: 'Which portal memory record holds the words, e.g. portal/about. This is the {{memory:...}} tag as a block.',
            },
        },
        maxPerSurface: 8,
        summary: 'A text you saved, shown here by name.',
    },
    {
        id: 'portal.board',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'surface.portalBoard',
        liveDomains: ['boards'],
        props: {
            slug: {
                type: 'string',
                maxLength: 120,
                description: 'Which board to show recent posts from. Only system and public boards are ever rendered.',
            },
            limit: {
                type: 'number',
                default: 5,
                min: 1,
                max: 20,
                description: 'How many recent posts to show.',
            },
        },
        maxPerSurface: 4,
        summary: 'The latest posts from one board, for announcements a visitor should see.',
    },

    // ── The showroom (2026-08-28). The front page as a demo floor for the store: everything on
    //    it is real, and the visitor can take one home. Components in views/landing-showroom*.js.
    {
        id: 'portal.showroom-hero',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.show',
        liveDomains: [],
        props: {
            picture: {
                type: 'boolean',
                default: true,
                description: 'Whether the full-width picture renders under the headline. Off gives a text-only hero.',
            },
        },
        maxPerSurface: 1,
        summary: 'The big headline at the top, the box a visitor types a wish into, and three smaller links under it: get your own, connect your AI, let your AI register you.',
    },
    {
        id: 'portal.wall-intro',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.wallIntro',
        liveDomains: [],
        props: {
            money: {
                type: 'boolean',
                default: true,
                description: 'Whether the payment-rails passage renders under the introduction: cards through Stripe, agents paying agents through x402, and the live proof link when this site has one.',
            },
        },
        maxPerSurface: 1,
        summary: 'A few lines above the app list saying what the apps are: whole systems built in an hour by chatting, several of which earn money.',
    },
    {
        id: 'portal.store',
        surfaces: ['portal'],
        presence: { kind: 'config', configKey: 'storeEnabled' },
        localeStem: 'landing.store',
        liveDomains: [],
        props: {
            fromPrice: {
                type: 'string',
                default: '19 €/mo',
                maxLength: 24,
                description: 'The sticker on the picture: the lowest price a visitor can get one for. Used only while the store has not published its own (see tiers).',
            },
            tiers: {
                type: 'string',
                default: 'Solo: 19 · Team: 59 · Office: 99 · Own machine: 179 · Compliance: 369 · Managed: from 2 000',
                maxLength: 240,
                description: 'The fallback price list as one line: "name: price" pairs separated by " · ", each price per month in euros (the € and "per month" are added on the page). The store is the source: when it publishes the public record ext:shop/tiers ({ from, tiers: [{ name, price }] }), the page shows that and this line is not read.',
            },
        },
        maxPerSurface: 1,
        summary: 'A link to the shop with its price list, read from the shop itself, and three reasons to buy. Shown only when this site has a shop set up (AIMEAT_SITE_STORE_URL).',
    },
    {
        id: 'portal.trust',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.trust',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'What this server promises: every action signed, AI content labelled, consent you can withdraw, GDPR requests as buttons, and a link to how AI content is marked.',
    },
    {
        id: 'portal.rooms',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.rooms',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'Two cards: agents a visitor can take into use from the incubator, and a space only they can see.',
    },
    {
        id: 'portal.close',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing.close',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'The closing words: this is free to try, with a link back up to the wish box and, when there is one, the shop.',
    },

    // 5. The front page as the message frame says it (2026-09-14, TARGET-075): say what you want,
    //    then make sure it happens. Seven blocks; the counters, the store and the safety list are
    //    the showroom's own blocks reused. Components in views/landing-v2*.js.
    {
        id: 'portal.frame-hero',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing2.hero',
        liveDomains: [],
        props: {
            picture: {
                type: 'boolean',
                default: true,
                description: 'Whether the full-width picture renders under the headline. Off gives a text-only hero.',
            },
        },
        maxPerSurface: 1,
        summary: 'The claim at the top: say what you want, then make sure it happens. The box a visitor types a wish into, "plug in the AI you already use" as the first link and "get your own" as the second, and the full-width picture.',
    },
    {
        id: 'portal.frame-ten',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing2.ten',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'Ten seconds of how it works: six outcomes one after another, the question why a visitor should care, and the answer: their AI gets these powers and they get them through it.',
    },
    {
        id: 'portal.frame-projector',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing2.proj',
        liveDomains: ['apps'],
        props: {},
        maxPerSurface: 1,
        summary: 'The slideshow: one big button, one slide per page of Settings & Controls and Admin and per app in the show, the menus around it as a word cloud with the current word lit. Optional for the visitor.',
    },
    {
        id: 'portal.frame-signage',
        surfaces: ['portal'],
        // Only where the operator names a screen (AIMEAT_SITE_SIGNAGE_URL). It was 'always' with
        // aimeat.io's own screen as the default, so every node's front page showed aimeat.io's example.
        presence: { kind: 'config', configKey: 'signageEnabled' },
        localeStem: 'landing2.signage',
        liveDomains: [],
        props: {
            url: {
                type: 'string',
                default: '',
                maxLength: 400,
                description: 'The address of the signage screen the frame shows. A public screen, so a visitor sees it without signing in. The page can frame an app of this node or an address on the same host as AIMEAT_SITE_SIGNAGE_URL, and no other. Empty uses the node\'s AIMEAT_SITE_SIGNAGE_URL.',
            },
            admin: {
                type: 'string',
                default: '',
                maxLength: 400,
                description: 'The address of the admin panel the screen was made in, which the second link opens. Empty uses the node\'s AIMEAT_SITE_SIGNAGE_ADMIN_URL.',
            },
        },
        maxPerSurface: 1,
        summary: 'The digital signage example as one app: the live screen framed on the page, with links to the full-size screen and to the admin panel it was made in.',
    },
    {
        id: 'portal.frame-cards',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing2.cards',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'Prompts and what they made: four cards, each with the prompt to copy, what it produced, how long it took and with which model.',
    },
    {
        id: 'portal.frame-wall',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing2.wall',
        liveDomains: ['apps'],
        props: {},
        maxPerSurface: 1,
        summary: 'The apps published here, the ones other people built first and this server\'s own after them.',
    },
    {
        id: 'portal.frame-linux',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing2.linux',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'Data and AI memory ownership, hosting choices, cloud AI processing limits, MIT-licensed protocol and server software, and a link to the business page.',
    },
    {
        id: 'portal.frame-close',
        surfaces: ['portal'],
        presence: { kind: 'always' },
        localeStem: 'landing2.close',
        liveDomains: [],
        props: {},
        maxPerSurface: 1,
        summary: 'The closing line, AI & me at work, at the shop, at 7 am, at the start, and the two buttons back to the demo and to the shop.',
    },
];
