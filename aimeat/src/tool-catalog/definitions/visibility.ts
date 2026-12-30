/**
 * @file src/tool-catalog/definitions/visibility.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI visibility tools: the owner's report (where people came from, which AIs
 *   fetched what, who read the discovery files, which purchases followed) and the owner's switch.
 *   On all three surfaces: the node's MCP endpoint (src/mcp/visibility.ts), the connector MCP and
 *   the CLI dispatch (src/tool-dispatch/tool-call-defs-visibility.ts), the last two over
 *   /v1/visibility/*.
 * @structure visibilityTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-05 — The answer test: aimeat_visibility_report describes `answer_test`, and
 *     aimeat_visibility_settings_set takes answer_test, answer_test_company and answer_test_run.
 *   2026-11-20 — `app` is the app's name without `.html`; the file name works too (services/app-record/app-ref.ts).
 *   2026-10-15 — aimeat_visibility_behaviour_fix asks app:write beside signals:write, and says it runs only while the fixer is on (feature-list audit 91).
 *   v1.3.0 — 2026-10-08 — aimeat_visibility_behaviour, _behaviour_set and _behaviour_fix: on-page behaviour and the fixing agent (layer D).
 *   2026-12-05 — aimeat_visibility_feed takes `currency`, `country` and `feeds`, and describes the Google and OpenAI feeds and the four kinds of product.
 *   v1.2.0 — 2026-10-08 — aimeat_visibility_feed: the product feeds for Copilot Checkout and Stripe (layer E).
 *   v1.1.0 — 2026-10-08 — aimeat_visibility_settings_set takes clarity_project_id and ga4_measurement_id (layer B).
 *   v1.0.0 — 2026-10-08 — Initial, for AI visibility (layer A).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const visibilityTools = [
    {
        name: 'aimeat_visibility_report',
        description: 'How people and AIs find the person\'s place, over the last `days` days (30 by default, 0 is today, up to 400): people by channel (an AI answer, search, social, another site, direct), people sent by each AI (ChatGPT, Copilot, Perplexity, Gemini, Claude...), the pages and apps each AI fetched because someone asked it (assistant) or to build its index (crawler), who read the machine-readable files (llms.txt, AGENTS.md, the MCP card, the UCP profile), and completed purchases by the channel they came from, with a row per day. Counting is on by default for every owner and keeps no address, cookie or visitor id. Each part has a sentence on what the number is worth; say those to the person rather than the bare numbers. It cannot show the question a person asked the AI: only whoever runs the AI sees that. `answer_test` is the answer test: what AI answer services (Perplexity, an OpenAI model and a Claude model that search the web) said when the place asked them about the person\'s company (opening hours, services and prices, location, contact), compared with the company\'s own public facts. In `answer_test.latest`, each question has the fact and one answer per service with a verdict (right, wrong, none for no information, failed, unchecked); for a wrong answer say what the service said, the fact, the source it named and the proposed correction. The answers come from each service\'s API and can differ from what the same service says in its own app; say that too. `latest` null means no test has run; `enabled` says whether the monthly test is on, `estimate` what one run costs, and `blocker` why a run cannot start (for example no public facts, with where to write them).',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'AI Visibility Report', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'signals:read',
        surfaces: ['appdev', 'commerce'],
        input: {
            days: { type: 'number', description: 'The window in days, counted back from today. 0 is today only. Default 30, at most 400.', zod: z.number().int().min(0).max(400) },
        },
    },
    {
        name: 'aimeat_visibility_settings_set',
        description: 'Change the person\'s visibility settings; only the fields you give change. `enabled` switches AI visibility counting off or on for the whole place (every app, the portfolio and company pages, the discovery files, purchases); it is on by default, and off keeps what was counted. Switch it off when the person\'s request or your task covers it, otherwise ask first: the report is how they see whether AIs find them. `clarity_project_id` and `ga4_measurement_id` add the person\'s OWN Microsoft Clarity or Google Analytics 4 to every page and app of the place (null removes one); the data goes to the person\'s own accounts. With the node\'s cookie banner on, the tags wait for the visitor\'s consent; without it the answer contains `tags_warning`, which you must tell the person: EU visitors need consent first. `answer_test: true` switches on the monthly answer test: once a month the place asks three AI answer services about the person\'s company and compares the answers with its public facts (read the result with aimeat_visibility_report, `answer_test`). It is off by default because every run spends the person\'s own AI balance: read the price in aimeat_visibility_report (`answer_test.estimate`), and switch it on when the person\'s request or your task covers that cost; otherwise say the price and ask first. `answer_test_run: true` runs the test now (the test must be on; it takes about a minute and the answer then contains the result as `answer_test_result`); it spends the same balance, under the same rule. `answer_test_company` names the company the test asks about when the person has several. Only the company\'s public facts and the question are sent out.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Not idempotent and open world since answer_test_run: each run is new AI calls to the person's provider.
        annotations: { title: 'AI Visibility Settings', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'signals:write',
        surfaces: ['appdev', 'commerce'],
        input: {
            enabled: { type: 'boolean', description: 'true counts, false stops counting.' },
            clarity_project_id: { type: 'string', description: 'The Microsoft Clarity project id (Clarity: Settings > Overview), 6 to 20 letters and digits. null removes it.', zod: z.string().max(40).nullable() },
            ga4_measurement_id: { type: 'string', description: 'The Google Analytics 4 measurement id of a web data stream, such as G-ABC123XYZ9. null removes it.', zod: z.string().max(40).nullable() },
            answer_test: { type: 'boolean', description: 'true switches the monthly answer test on, false off. Off by default: every run spends the person\'s AI balance.' },
            answer_test_company: { type: 'string', description: 'The address label (slug) of the company the answer test asks about, as aimeat_company_list gives it. null goes back to the first company with public facts.', zod: z.string().max(63).nullable() },
            answer_test_run: { type: 'boolean', description: 'true runs the answer test now. The test must be on. It spends the person\'s AI balance.' },
        },
    },
    {
        name: 'aimeat_visibility_feed',
        description: 'The person\'s product feeds for AI shopping: what they sell here, in euros or dollars, as the files Microsoft Merchant Center (Copilot), Google Merchant Center, OpenAI (ChatGPT shopping) and Stripe agent checkout read. With no field it reads the feeds: whether they are on, the `currency` they show, and in `feeds` one entry per feed with its public address, whether it is on, how many products of which kind it carries, when a reader last fetched it and what the person must do at that service (`todo`); then every product listed with its feed id, price and page, and `skipped`: what was left out and why. Listed: public offers, priced app tools, the products an app sells once (while its sale is open) and the items of a shop the person runs, each with a price in whole cents in the feed\'s currency; packages are not. A product priced only in a currency the payment setup here does not take is left out and named. An AI agent can buy offers and app tools through this place\'s own checkout; the other two kinds are bought on their page. `currency` ("EUR" or "USD") chooses the currency the feeds show; a reader gets the other one by adding ?currency=USD or ?currency=EUR to a feed address. `feeds` switches one feed on or off ({ "google": true }); Google and OpenAI are off until switched on. OpenAI takes a feed only from a seller it approved, and a feed opens no checkout there: say so to the person. `enabled`, `brand`, `country`, `return_policy_label`, `store_url` and `product_links` (sku to page address; null removes) change the feeds; only the fields given change. `stripe_sync: "send"` pushes the catalog into the person\'s OWN Stripe with their selling key, and `"check"` reads that import\'s status again. The person connects their own accounts at each service to the feed address; say the todo lines to them.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Not idempotent: stripe_sync "send" starts a new import at Stripe each time. Open world: it talks to Stripe.
        annotations: { title: 'Product Feeds for AI Shopping', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'signals:write',
        surfaces: ['appdev', 'commerce'],
        input: {
            enabled: { type: 'boolean', description: 'true publishes the feeds that are switched on; false answers 404 at every feed address.' },
            currency: { type: 'string', description: 'The currency the feeds show prices in: "EUR" or "USD". A product with no price in it is left out and named in `skipped`.', enum: ['EUR', 'USD'], zod: z.enum(['EUR', 'USD']) },
            country: { type: 'string', description: 'The country the person sells to, two letters (FI, US). Google\'s feed then states shipping 0 for a digital product, and OpenAI\'s feed names the country. null removes it.', zod: z.string().max(2).nullable() },
            feeds: { type: 'object', description: 'A switch per feed: { "microsoft": boolean, "google": boolean, "openai": boolean }. Only the ones given change. Microsoft is on unless switched off; Google and OpenAI are off until switched on.', zod: z.object({ microsoft: z.boolean().optional(), google: z.boolean().optional(), openai: z.boolean().optional() }).strict() },
            brand: { type: 'string', description: 'The brand and seller name shown with every product (70 characters). Defaults to the person\'s display name; null resets.', zod: z.string().max(70).nullable() },
            return_policy_label: { type: 'string', description: 'The label of the return policy the person set in Merchant Center (Store settings > UCP settings), 50 characters. null removes it.', zod: z.string().max(50).nullable() },
            store_url: { type: 'string', description: 'Where a product with no page of its own links: an https address. Defaults to the place\'s front page. null resets.', zod: z.string().max(2048).nullable() },
            product_links: { type: 'object', description: 'A product page per sku (the `sku` of a listed product, as this tool reads it) to an https address. Merged; a null value removes that link.', zod: z.record(z.string().max(300), z.string().max(2048).nullable()) },
            stripe_profile_id: { type: 'string', description: 'The person\'s Stripe network profile id (profile_…, Stripe Dashboard > Agentic commerce). With it and a selling key, the place\'s own UCP checkout takes Stripe shared payment tokens from AI platforms. null removes it.', zod: z.string().max(80).nullable() },
            stripe_sync: { type: 'string', description: '"send" pushes the catalog into the person\'s own Stripe now; "check" reads the last import\'s status.', enum: ['send', 'check'], zod: z.enum(['send', 'check']) },
        },
    },
    {
        name: 'aimeat_visibility_behaviour',
        description: 'What people do on the person\'s apps, over the last `days` days (7 by default, up to 56): views by screen size (phone, tablet, computer), how far the page was scrolled, dead clicks (a click on a button or something that looks clickable after which nothing changed) and rage clicks (three quick clicks in one spot), by element, and `findings`: one line each, such as "On phones, 14 clicks on button#buy changed nothing on the page." Say the findings to the person in their language. With `app` (a filename) it covers that app and adds the click grid. Counting is on by default for every app and keeps no address, cookie, visitor id, keystroke, page text or recording. `fixer` says whether the weekly fixing agent is on.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'On-page Behaviour', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'signals:read',
        surfaces: ['appdev', 'commerce'],
        input: {
            app: { type: 'string', description: 'One app\'s name, such as shop (its file name shop.html works too). Without it, every app of the person.', zod: z.string().min(1).max(200) },
            days: { type: 'number', description: 'The window in days, counted back from today. Default 7, at most 56.', zod: z.number().int().min(0).max(56) },
        },
    },
    {
        name: 'aimeat_visibility_behaviour_set',
        description: 'Change the person\'s on-page behaviour settings; only the fields you give change. `app` with `app_enabled: false` removes the behaviour script from that app (what was counted stays), `true` puts it back. `fixer: true` switches on the weekly fixing agent: once a week it reads each app\'s findings, asks the person\'s own AI for a corrected app, and writes it as the app\'s draft. It never publishes, and it leaves a draft the person wrote alone. Each run spends the person\'s AI credit: switch it on when their request or your task covers that, otherwise ask first. The answer contains the switches and the last runs.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'On-page Behaviour Settings', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'signals:write',
        surfaces: ['appdev', 'commerce'],
        input: {
            app: { type: 'string', description: 'The app\'s filename, with app_enabled.', zod: z.string().min(1).max(200) },
            app_enabled: { type: 'boolean', description: 'true counts the app, false removes the script from it. Given with app.' },
            fixer: { type: 'boolean', description: 'true switches the weekly fixing agent on, false off. Off by default.' },
        },
    },
    {
        name: 'aimeat_visibility_behaviour_fix',
        description: 'Run the fixing agent on one of the person\'s apps now: it reads the app\'s findings of the last seven days, asks the person\'s own AI for a corrected app, and writes it as the app\'s DRAFT. It never publishes: the live app stays as it is until the person publishes the draft (aimeat_app_draft_publish). It does not replace a draft the person wrote. The answer is the run: the findings, whether a draft was written, the model, and a note when none was. It spends the person\'s AI credit; ask before you run it. It runs only while the person has the fixing agent switched on (aimeat_visibility_behaviour_set with fixer: true).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Not idempotent: each run is a new AI call and may write a new draft. Open world: it calls the person's AI provider.
        annotations: { title: 'Fix an App from its Findings', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        // It writes the app's draft, so it asks app:write as the draft routes do (feature-list audit 91).
        scope: ['signals:write', 'app:write'],
        surfaces: ['appdev', 'commerce'],
        input: {
            app: { type: 'string', description: 'The app\'s name, such as shop (its file name shop.html works too).', required: true, zod: z.string().min(1).max(200) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
