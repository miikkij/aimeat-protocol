/**
 * @file src/services/ai/tool-setup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The canonical per-tool setup table: for each AI tool, how to attach THIS node over
 *   MCP, and where that tool keeps its persistent instructions field. Served from the node so
 *   every surface reads the same answer.
 *
 *   It lives here rather than in the SPA because the second consumer cannot import from the first:
 *   the Experience Center is a standalone published app on its own origin. A copy in each would
 *   drift, and drifting setup instructions are worse than none — the reader follows them, fails,
 *   and concludes the product is broken rather than the page stale.
 *
 *   Every step is something to CLICK or TYPE, with the literal UI label, and every field a form
 *   asks for is listed with the value to put in it, including the ones to leave empty (a blank
 *   OAuth field reads as a missing step otherwise). Each tool carries its vendor's own doc URL, so
 *   a reader can check rather than trust, and so the page degrades honestly when a vendor moves
 *   their UI.
 *
 *   Sources, all read again on 2027-01-02, the model names with them
 *   (MODEL_RECOMMENDATION.reviewedOn is that date, and moves only when they are read; ChatGPT at
 *   https://help.openai.com/en/articles/20001354):
 *   - Claude connectors https://claude.com/docs/connectors/custom/add-unlisted and
 *     https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp
 *   - Claude personalization https://support.claude.com/en/articles/10185728-understanding-claude-s-personalization-features
 *   - Claude Code MCP https://code.claude.com/docs/en/mcp
 *   - ChatGPT https://developers.openai.com/api/docs/guides/custom-mcp-server and
 *     https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt
 *   - Codex MCP https://learn.chatgpt.com/docs/extend/mcp?surface=cli
 *   - Grok Build, formerly Cursor https://docs.grok.com/build/agents-window/mcp (cursor.com redirects there)
 *   - VS Code MCP https://code.visualstudio.com/docs/agent-customization/mcp-servers
 *   - Grok connectors https://docs.grok.com/grok/connectors
 *   - Mistral https://docs.mistral.ai/le-chat/knowledge-integrations/connectors/mcp-connectors
 *   - LM Studio https://lmstudio.ai/docs/app/mcp and https://lmstudio.ai/changelog/lmstudio-v0.4.10
 *   - Gemini CLI https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md
 *   - Gemini app https://support.google.com/gemini/answer/17209137 and
 *     https://support.google.com/gemini/answer/15235603 (Gems)
 *   - Perplexity https://www.perplexity.ai/help-center/en/articles/13915507-adding-custom-remote-connectors
 *   - OpenClaw https://docs.openclaw.ai/cli/mcp/transports
 *   - Copilot Studio https://learn.microsoft.com/en-us/microsoft-copilot-studio/mcp-add-existing-server-to-agent
 * @structure buildAiToolSetup(config, { lang }) -> AiTool[] (strings already localized, URLs
 *   already resolved against this node's base URL). The branch decision that reads this list
 *   (aliases, resolveAiClient, decideBranch, the question options) is in ai-tool-branch.ts.
 * @usage import { buildAiToolSetup } from './tool-setup.js';
 * @version-history
 *   v1.14.0 — 2027-01-02 — Every source read again. Changed at the vendors: Claude's connector window,
 *     ChatGPT (no Developer mode, the plugin is installed, no page names Pro), Cursor is Grok Build,
 *     VS Code lists servers under MCP Servers, Gemini CLI's free accounts moved to Antigravity CLI, the
 *     Gemini app's History and Gems, Perplexity's Plugins page, Mistral's plans, Copilot Studio's
 *     classic view. VS Code's link, command and file keep the `servers` format: VS Code calls it the
 *     older one and passes such a server on to Copilot.
 *   v1.13.0 — 2026-12-26 — `mcp.quick` on claude.ai, ChatGPT and Grok: the plan in one line and three
 *     steps, for the new home's start card (tool-setup-quick.ts).
 *   2026-12-27 — An address loses its trailing slashes in one pass (CodeQL js/polynomial-redos).
 *   v1.12.1 — 2026-12-23 — The approved wording: connect, client program and transport in Finnish, server URL in English.
 *   v1.12.0 — 2026-12-13 — Spanish (?lang=es): a Spanish page showed the agent card's connect panel
 *     in English. The Spanish words are in tool-setup.es.ts, keyed by the English text.
 *   v1.11.3 — 2026-12-02 — Claude's plan line says to use Pro or higher, not that a free account is
 *     enough (a paid AI is needed: Solo walk C13).
 *   v1.11.2 — 2026-11-15 — The ChatGPT step says where you can also start, not "the way in".
 *   v1.11.1 — 2026-11-05 — Moved unchanged from src/services/ai-tool-setup.ts to src/services/ai/tool-setup.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.11.0 — 2026-11-04 — Codex: `codex mcp add` starts the sign-in itself and waits for it, and the
 *     sign-in dies with the command (measured with codex-cli 0.166.0), so the steps say to run it in
 *     a terminal of one's own and leave it running. mcp.troubleshooting says what each failure means.
 *   v1.10.0 — 2026-10-30 — The sources last checked 2026-07-31 checked again: Claude's instructions are
 *     under Settings > Your Claude, thinking is always on in Opus 5.5 and Fable 5.1, ChatGPT's model is
 *     GPT-6 at a thinking level, VS Code's scope is Global > Copilot Global and its tools are under
 *     Chat: Open Customizations, and Grok connectors are open to every Grok user.
 *   v1.9.0 — 2026-10-11 — The consumer Gemini app joins the table as `region-dependent` (Jouni's
 *     ruling, 2026-10-11): Google lets it add a custom MCP server in the United States only, under
 *     the conditions its row states. Until then the app counted as one that cannot connect.
 *   v1.8.0 — 2026-10-11 — One table: the repository's fifteen platform reports are gone, and their
 *     checked facts are here.
 *     New tools: Mistral (Le Chat, now Vibe), LM Studio, Gemini CLI, Perplexity, OpenClaw and Copilot
 *     Studio. Corrected against each vendor's own documentation on 2026-10-11: claude.ai and Claude
 *     Desktop add a connector under Customize > Connectors, and the dialog may ask for an OAuth client
 *     choice; ChatGPT adds a custom MCP server from chatgpt.com/plugins (or Settings > Apps > Advanced
 *     settings > Developer mode on Business, Enterprise and Edu), with read and write tools on
 *     Business, Enterprise and Edu and read-only tools on Pro; Cursor's MCP is on its paid plans and
 *     it takes SSE as well; Codex signs in with `codex mcp login`. The vendor addresses are listed
 *     above. The branch decision moved unchanged to ai-tool-branch.ts (max-file-lines).
 *   v1.7.0 — 2026-09-29 — `mcp.install.app` on Claude Code, Cursor and VS Code: the desktop app,
 *     which attaches those three in one click with no terminal and no file. The offer and its
 *     fixed download addresses live in services/ai/internal/desktop-app-offer.ts.
 *   v1.6.1 — 2026-09-18 — The model names in the three setup notes come from
 *     services/ai/model-recommendation.ts, which also carries the "verified" date below.
 *   v1.6.0 — 2026-09-18 — A name two apps share (Gemini, Microsoft Copilot) raises ONE question,
 *     `which-variant`, and the person's answer decides: the Gemini app goes to B, Gemini CLI to A.
 *     Neither name was known before, so such a person lost one attempt down the MCP road before
 *     the prompt-driven road opened. The file's rule is kept and tested: a name, the person's or
 *     a model's, never reaches B. The answer travels in the existing `client` field. Ruled by the
 *     developer in the instruction review.
 *   v1.5.0 — 2026-08-27 — `mcp.install` on Claude Code, VS Code and Cursor: the one-click link and
 *     the config file GET /v1/connect/mcp.json serves. Both come from services/mcp-install.ts, so
 *     what this table advertises and what that route hands over cannot drift. The steps stay: a
 *     link is blocked often enough, and a person who wants to read the file before saving it is
 *     not doing anything wrong. The VS Code `code --add-mcp` line gains the explicit
 *     `"type":"http"` its own config format requires, matching the file and the link.
 *   v1.4.0 — 2026-08-17 — A model recommendation on every chat-app tool (claude.ai, Claude
 *     Desktop, ChatGPT, Grok, goose): pick the strongest model, thinking on. Watched in
 *     production: onboarding on a mid-tier default model wanders and stalls; the same steps on a
 *     strong model complete first try. The developer tools (Claude Code, Codex, Cursor, VS Code)
 *     carry no line — their users choose models deliberately already.
 *   v1.3.0 — 2026-08-16 — goose joins the table as the ninth tool. It has been a supported
 *     client since the connect adapter shipped (src/cli/connect/clients/goose.ts), so a person
 *     who chose it was told to configure something this page did not list. Free on its own
 *     tier: it is Apache-2.0 and brings its own model provider.
 *   v1.2.0 — 2026-08-07 — REMAKE phase 1: the alias map (what a model may call its own app →
 *     one of these eight ids) and the branch decision live here, next to the list, because an
 *     earlier draft put them in a five-row table of their own and that table would have dropped
 *     ChatGPT, Grok and Codex users into branch B for no reason. Each tool now states its
 *     `capability` ('yes' | 'plan-dependent') so a paid-tier requirement is asked about rather
 *     than assumed either way.
 *   v1.0.0 — 2026-07-31 — Moved here from public/js/ai-tool-setup.js so the SPA and the
 *     Experience Center read one table instead of two copies.
 *   v1.1.0 — 2026-08-07 — claude.ai moved first and flagged `recommended` (UX-remake v3, K2):
 *     the free tier's single custom-connector slot is enough to start, and array order doubles
 *     as the default selection in the pickers.
 */
import type { AimeatConfig } from '../../config.js';
import { stripTrailingSlashes } from '../../utils/url-validator.js';
import { MODEL_RECOMMENDATION as MODEL } from './model-recommendation.js';
import { MCP_INSTALL_SCRIPT_OS, mcpConfigFile, mcpInstallLink, mcpInstallScript, type McpInstallClientId } from '../mcp/install.js';
import { desktopAppOffer, type DesktopAppOffer } from './internal/desktop-app-offer.js';
import { TOOL_SETUP_ES } from './internal/tool-setup.es.js';
import { quickStartOf, type ToolQuickStart } from './tool-setup-quick.js';

export interface AiToolParam {
    /** The field label as the tool's own UI spells it. */
    label: string;
    /** What to put in it. Empty string means: leave the field empty, deliberately. */
    value: string;
    note?: string;
}

/**
 * Whether this app can open an MCP connection at all. Every tool in this table can — that is why
 * it is in the table — so the distinction is the condition the vendor puts on it: a paid tier
 * (`plan-dependent`), or where the person is and what account they use (`region-dependent`).
 * Either one is a question to ask the person, never a reason to refuse them.
 */
export type McpCapability = 'yes' | 'plan-dependent' | 'region-dependent';

/**
 * The short way in, for the clients that have one: a link that installs the server in one click,
 * and a configuration file this node serves ready to save.
 *
 * It sits BESIDE the steps rather than replacing them. The steps are what a person falls back on
 * when the link is blocked, when they are on a machine where the client is not installed, or when
 * they want to see what is being written before it is written. Both are always true at once.
 */
export interface AiToolInstall {
    /** Opens the client with the server pre-filled. Absent for a client with no such link. */
    link?: { label: string; href: string; note: string };
    /** The client's own config file, from GET /v1/connect/mcp.json. Carries no credential. */
    file?: { label: string; url: string; filename: string; where: string };
    /**
     * A script a person double-clicks, from GET /v1/connect/install: one per desktop, for the
     * client that has a one-line command and no install link (Claude Code). Absent for the rest.
     */
    scripts?: { os: 'windows' | 'mac'; label: string; url: string; filename: string; note: string }[];
    /** The desktop app, which attaches this tool in one click (services/ai/internal/desktop-app-offer.ts). */
    app?: DesktopAppOffer;
}

export interface AiTool {
    id: string;
    label: string;
    /** The tool we point a first-timer at (K2: free tier's one connector slot is enough). */
    recommended?: boolean;
    mcp: {
        docs: string;
        steps: string[];
        /** The plan in one line and three short steps, for the tools that have it (tool-setup-quick.ts). */
        quick?: ToolQuickStart;
        /** A literal command line, when the tool is attached from a terminal instead of a form. */
        command?: string;
        /** The one-click link and the ready-made config file, for the clients that have them. */
        install?: AiToolInstall;
        params: AiToolParam[];
        /**
         * Whether the free tier can do this. Defaults to 'yes' when absent. Derived from `plans`
         * below and stated separately so the branch decision reads a value rather than parsing
         * a sentence written for a human.
         */
        capability?: McpCapability;
        /**
         * Which plans can do this at all — the most common reason setup fails. For a
         * `region-dependent` tool, the vendor's conditions (country, age, account, language).
         */
        plans?: string;
        /** A caution that belongs to the tool, not to us. */
        warn?: string;
        note?: string;
        /** What a person or their AI sees when the sign-in goes wrong, and what to do about it. */
        troubleshooting?: string[];
    };
    instructions: {
        where: string;
        docs?: string;
    };
}

export type Lang = 'en' | 'fi' | 'es';
export const lang = (v?: string): Lang => (v === 'fi' ? 'fi' : v === 'es' ? 'es' : 'en');
/**
 * Pick the reader's language. Written as a helper so every string below reads as a pair. Spanish is
 * the third argument where the English is built from values (a template), and otherwise comes from
 * tool-setup.es.ts by the English text; a string missing there is said in English, and
 * test/unit/ai-tool-setup-es.test.ts fails on it.
 */
export const s = (l: Lang, en: string, fi: string, es?: string) =>
    (l === 'fi' ? fi : l === 'es' ? (es ?? TOOL_SETUP_ES[en] ?? en) : en);

export function buildAiToolSetup(config: AimeatConfig, opts: { lang?: string } = {}): AiTool[] {
    const l = lang(opts.lang);
    const node = stripTrailingSlashes(config.baseUrl);
    const mcpUrl = `${node}/v1/mcp`;

    const nameParam = (): AiToolParam => ({
        label: 'Name',
        value: 'AIMEAT',
        note: s(l, 'Free text. It is only the label you will see in the connector list.',
            'Vapaa teksti. Se on vain nimi, jonka näet konnektorilistassa.'),
    });
    /**
     * The short way in for one client. The shapes and the link format live in mcp-install.ts, which
     * the download route reads too, so what this table advertises and what that route serves cannot
     * drift apart. Only the words are written here.
     */
    const install = (id: McpInstallClientId, where: string, linkLabel?: string): AiToolInstall => {
        const href = mcpInstallLink(id, mcpUrl);
        const { filename } = mcpConfigFile(id, mcpUrl);
        // The double-click scripts, for the client that has them. The route decides which client
        // that is (mcp-install.ts), so a client this table lists can never advertise a script the
        // route refuses to serve.
        const scripts = MCP_INSTALL_SCRIPT_OS.flatMap((os) => {
            const sc = mcpInstallScript(id, os, mcpUrl);
            if (!sc) return [];
            return [{
                os,
                label: os === 'windows'
                    ? s(l, 'Windows: download the install script', 'Windows: lataa asennusskripti')
                    : s(l, 'Mac: download the install script', 'Mac: lataa asennusskripti'),
                url: `${node}/v1/connect/install?client=${id}&os=${os}`,
                filename: sc.filename,
                note: os === 'windows'
                    ? s(l, 'Double-click the file: it runs the one command and waits for a key so you can read the result.',
                        'Kaksoisklikkaa tiedostoa: se ajaa yhden komennon ja odottaa näppäintä, jotta ehdit lukea tuloksen.')
                    : s(l, 'Double-click the file. If the Mac refuses a downloaded script, right-click it and choose Open, once.',
                        'Kaksoisklikkaa tiedostoa. Jos Mac ei suostu avaamaan ladattua skriptiä, klikkaa sitä hiiren oikealla ja valitse kerran Open.'),
            }];
        });
        return {
            ...(href && linkLabel ? {
                link: {
                    label: linkLabel,
                    href,
                    note: s(l, 'The client asks you to confirm, then the sign-in opens in your browser.',
                        'Sovellus pyytää vahvistuksen, ja kirjautuminen avautuu sen jälkeen selaimessa.'),
                },
            } : {}),
            ...(scripts.length ? { scripts } : {}),
            // The three clients this helper serves are exactly the three the desktop app writes.
            app: desktopAppOffer(l),
            file: {
                label: s(l, `Download ${filename}`, `Lataa ${filename}`,
                    `Descargar ${filename}`),
                url: `${node}/v1/connect/mcp.json?client=${id}`,
                filename,
                where,
            },
        };
    };

    const oauthParam = (): AiToolParam => ({
        label: 'OAuth Client ID / Client Secret',
        value: '',
        note: s(l, 'You do not need these. This server registers the client automatically (RFC 7591), so there is nothing to paste. If the window asks which OAuth client to use, keep the one Claude has chosen: Claude’s own client and automatic registration both work here.',
            'Näitä ei tarvita. Tämä palvelin rekisteröi asiakasohjelman automaattisesti (RFC 7591), joten liitettävää ei ole. Jos ikkuna kysyy, mitä OAuth-asiakasohjelmaa käytetään, pidä Clauden valitsema vaihtoehto: Clauden oma asiakasohjelma ja automaattinen rekisteröinti toimivat molemmat.'),
    });

    const tools: AiTool[] = [
        // claude.ai first ON PURPOSE (UX-remake v3, K2): it is the recommended first path — the
        // free tier's single custom-connector slot is enough to start, and the array order is
        // also the default selection in every picker built on this table.
        {
            id: 'claude-web',
            label: 'claude.ai',
            recommended: true,
            mcp: {
                docs: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
                steps: [
                    s(l, 'Open claude.ai and go to Customize, then Connectors.',
                        'Avaa claude.ai ja mene kohtaan Customize ja sieltä Connectors.'),
                    s(l, 'Click Add, then Add custom connector.', 'Klikkaa Add ja valitse Add custom connector.'),
                    s(l, 'Give the server URL below, and the name if the window asks for one. Click Continue if you see it, keep the sign-in method Claude has chosen, and click Add.',
                        'Anna alla oleva palvelimen osoite ja nimi, jos ikkuna kysyy sitä. Klikkaa Continue, jos se näkyy, pidä Clauden valitsema kirjautumistapa ja klikkaa Add.'),
                    s(l, 'Sign in to this server in the tab that opens, with your own account.',
                        'Kirjaudu tälle palvelimelle avautuvassa välilehdessä omalla tililläsi.'),
                    s(l, 'Start a NEW conversation.', 'Aloita UUSI keskustelu.'),
                ],
                params: [nameParam(), { label: 'Remote MCP server URL', value: mcpUrl }, oauthParam()],
                plans: s(l, 'Pro, Max, Ultra, Team and Enterprise. A free account can hold one custom connector, but its limits run out in real work, so use Pro or a higher plan. On Team and Enterprise an owner adds it under Organization settings > Connectors > Add > Custom > Web, and until they do, you cannot. This server must be reachable from the public internet.',
                    'Pro, Max, Ultra, Team ja Enterprise. Ilmaisella tilillä voi olla yksi oma konnektori, mutta sen käyttörajat eivät riitä varsinaiseen työhön, joten käytä Pro-tasoa tai ylempää. Team- ja Enterprise-tileillä omistaja lisää sen kohdassa Organization settings > Connectors > Add > Custom > Web, ja ennen sitä et voi lisätä sitä itse. Tämän palvelimen pitää olla saavutettavissa julkisesta internetistä.'),
                note: s(l, `Pick ${MODEL.claude} or better in the model menu, with thinking on (on the newest models it is always on). The connection steps and the first conversations go right the first time on a strong model.`,
                    `Valitse mallivalikosta ${MODEL.claude} tai parempi, ajattelu päällä (uusimmissa malleissa se on aina päällä). Vahvalla mallilla yhdistäminen ja ensimmäiset keskustelut onnistuvat kerralla.`,
                    `Elige ${MODEL.claude} o uno mejor en el menú de modelos, con el razonamiento activado (en los modelos más nuevos siempre está activado). Con un modelo potente, la conexión y las primeras conversaciones salen bien al primer intento.`),
            },
            instructions: {
                where: s(l, 'Settings > Your Claude > Instructions (Account > Instructions for Claude in the older settings). Applies to every new conversation on the account.',
                    'Settings > Your Claude > Instructions (vanhemmissa asetuksissa Account > Instructions for Claude). Koskee jokaista uutta keskustelua tällä tilillä.'),
                docs: 'https://support.claude.com/en/articles/10185728-understanding-claude-s-personalization-features',
            },
        },
        {
            id: 'claude-desktop',
            label: 'Claude Desktop',
            mcp: {
                docs: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
                steps: [
                    s(l, 'Open Claude Desktop and go to Customize, then Connectors.',
                        'Avaa Claude Desktop ja mene kohtaan Customize ja sieltä Connectors.'),
                    s(l, 'Click Add, then Add custom connector.', 'Klikkaa Add ja valitse Add custom connector.'),
                    s(l, 'Give the server URL below, and the name if the window asks for one. Click Continue if you see it, keep the sign-in method Claude has chosen, and click Add.',
                        'Anna alla oleva palvelimen osoite ja nimi, jos ikkuna kysyy sitä. Klikkaa Continue, jos se näkyy, pidä Clauden valitsema kirjautumistapa ja klikkaa Add.'),
                    s(l, 'A browser tab opens for sign-in. Sign in to this server with your own account and approve the access it asks for.',
                        'Selaimeen avautuu välilehti kirjautumista varten. Kirjaudu tälle palvelimelle omalla tililläsi ja hyväksy pyydetyt käyttöoikeudet.'),
                    s(l, 'Start a NEW conversation. A chat that was already open does not get the tools.',
                        'Aloita UUSI keskustelu. Jo avoinna olleessa keskustelussa työkalut eivät ole käytettävissä.'),
                ],
                params: [nameParam(), { label: 'Remote MCP server URL', value: mcpUrl }, oauthParam()],
                plans: s(l, 'Pro, Max, Ultra, Team and Enterprise. A free account can hold exactly one custom connector, but its limits run out in real work, so use Pro or a higher plan.',
                    'Pro, Max, Ultra, Team ja Enterprise. Ilmaisella tilillä voi olla tasan yksi oma konnektori, mutta sen käyttörajat eivät riitä varsinaiseen työhön, joten käytä Pro-tasoa tai ylempää.'),
                note: s(l, `Pick ${MODEL.claude} or better in the model menu, with thinking on (on the newest models it is always on). The connection steps and the first conversations go right the first time on a strong model.`,
                    `Valitse mallivalikosta ${MODEL.claude} tai parempi, ajattelu päällä (uusimmissa malleissa se on aina päällä). Vahvalla mallilla yhdistäminen ja ensimmäiset keskustelut onnistuvat kerralla.`,
                    `Elige ${MODEL.claude} o uno mejor en el menú de modelos, con el razonamiento activado (en los modelos más nuevos siempre está activado). Con un modelo potente, la conexión y las primeras conversaciones salen bien al primer intento.`),
            },
            instructions: {
                where: s(l, 'Settings > Your Claude > Instructions (Account > Instructions for Claude in the older settings). Applies to every new conversation on the account.',
                    'Settings > Your Claude > Instructions (vanhemmissa asetuksissa Account > Instructions for Claude). Koskee jokaista uutta keskustelua tällä tilillä.'),
                docs: 'https://support.claude.com/en/articles/10185728-understanding-claude-s-personalization-features',
            },
        },
        {
            id: 'claude-code',
            label: 'Claude Code (CLI)',
            mcp: {
                docs: 'https://code.claude.com/docs/en/mcp',
                steps: [
                    s(l, 'Run the command below in a terminal. Add -s user to make it available in all your projects; without it the server is added for the current project only.',
                        'Aja alla oleva komento terminaalissa. Lisää -s user, jos haluat sen kaikkiin projekteihisi; ilman sitä palvelin lisätään vain nykyiseen projektiin.'),
                    s(l, 'Run claude mcp list. The server should show as Connected. Needs authentication means the sign-in has not been completed yet.',
                        'Aja claude mcp list. Palvelimen pitäisi näkyä tilassa Connected. Needs authentication tarkoittaa, että kirjautumista ei ole viety loppuun.'),
                    s(l, 'Inside Claude Code, type /mcp to see the server and its tool count.',
                        'Claude Coden sisällä kirjoita /mcp, niin näet palvelimen ja sen työkalujen määrän.'),
                ],
                command: `claude mcp add --transport http aimeat ${mcpUrl}`,
                install: install('claude-code',
                    s(l, 'Save it as .mcp.json at the root of a project. Claude Code offers the server to whoever opens that project, and it can be committed: there is nothing private in it.',
                        'Tallenna se nimellä .mcp.json projektin juureen. Claude Code tarjoaa palvelinta jokaiselle, joka avaa projektin, ja tiedoston voi viedä versionhallintaan: siinä ei ole mitään yksityistä.')),
                params: [
                    {
                        label: '--transport', value: 'http',
                        note: s(l, 'Streamable HTTP. In JSON config the same transport is also spelled streamable-http.',
                            'Streamable HTTP. JSON-konfiguraatiossa sama siirtotapa kirjoitetaan myös muodossa streamable-http.'),
                    },
                    {
                        label: s(l, 'Server name', 'Palvelimen nimi'), value: 'aimeat',
                        note: s(l, 'Your own choice. It is the name you will see in /mcp.',
                            'Oma valintasi. Se on nimi, jonka näet /mcp-listassa.'),
                    },
                    { label: 'URL', value: mcpUrl },
                    {
                        label: '-s / --scope', value: 'local | project | user',
                        note: s(l, 'local is the default (this project, only you). user makes it available in all your projects. project writes it into .mcp.json and shares it with the team.',
                            'local on oletus (tämä projekti, vain sinä). user tuo sen kaikkiin projekteihisi. project kirjoittaa sen .mcp.json-tiedostoon ja jakaa tiimille.'),
                    },
                ],
            },
            instructions: {
                where: s(l, 'CLAUDE.md at the root of the project. Claude Code reads it at the start of every session. For all your projects at once, ~/.claude/CLAUDE.md.',
                    'CLAUDE.md projektin juuressa. Claude Code lukee sen jokaisen istunnon alussa. Kaikkiin projekteihin kerralla: ~/.claude/CLAUDE.md.'),
                docs: 'https://code.claude.com/docs/en/memory',
            },
        },
        {
            id: 'chatgpt',
            label: 'ChatGPT',
            mcp: {
                docs: 'https://developers.openai.com/api/docs/guides/custom-mcp-server',
                steps: [
                    s(l, 'Open ChatGPT in a browser. The desktop and mobile apps cannot do this.',
                        'Avaa ChatGPT selaimessa. Työpöytä- ja mobiilisovellukset eivät tähän pysty.'),
                    s(l, 'Go to chatgpt.com/plugins, click + and choose Add custom MCP server. You do not need to turn Developer mode on.',
                        'Mene osoitteeseen chatgpt.com/plugins, klikkaa + ja valitse Add custom MCP server. Developer modea ei tarvitse kytkeä päälle.'),
                    s(l, 'Fill the fields with the values below and choose OAuth as the authentication. The URL must end in /v1/mcp; without the path it will not connect.',
                        'Täytä kentät alla olevilla arvoilla ja valitse tunnistautumiseksi OAuth. Osoitteen pitää päättyä merkkijonoon /v1/mcp. Ilman polkua yhteys ei toimi.'),
                    s(l, 'Confirm with I understand and want to continue, choose Create as a plugin, and then install the plugin. Sign in when ChatGPT asks: during the installation, or the first time it uses a tool.',
                        'Vahvista valinnalla I understand and want to continue, valitse Create as a plugin ja asenna sitten lisäosa. Kirjaudu, kun ChatGPT pyytää: asennuksen aikana tai kun se käyttää työkalua ensimmäisen kerran.'),
                    s(l, 'Start a new conversation and call it with @AIMEAT.',
                        'Aloita uusi keskustelu ja kutsu AIMEATia kirjoittamalla @AIMEAT.'),
                ],
                params: [
                    { label: 'Name', value: 'AIMEAT' },
                    { label: 'Server URL', value: mcpUrl },
                    {
                        label: 'Authentication', value: 'OAuth',
                        note: s(l, 'This server registers the client itself (RFC 7591), so there is no client ID or secret to paste.',
                            'Tämä palvelin rekisteröi asiakasohjelman itse (RFC 7591), joten Client ID- tai Client Secret -arvoa ei tarvitse liittää.'),
                    },
                ],
                capability: 'plan-dependent',
                plans: s(l, 'Business, Enterprise and Edu, with read and write tools. On Business an admin or owner adds it; on Enterprise and Edu also a member who has been given the permission. OpenAI’s pages do not say whether Pro, Plus or Free can add one: you can if + shows Add custom MCP server. Browser only, not in the apps.',
                    'Business, Enterprise ja Edu, luku- ja kirjoitustyökalut. Business-tasolla sen lisää ylläpitäjä tai omistaja, Enterprise- ja Edu-tasoilla myös jäsen, joka on saanut siihen luvan. OpenAI:n sivut eivät kerro, voiko Pro-, Plus- tai ilmaisella tasolla lisätä palvelimen: voit, jos +-valikossa on Add custom MCP server. Vain selaimessa, ei sovelluksissa.'),
                warn: s(l, 'OpenAI marks a custom MCP server as being for people who understand the risk: a server can carry tools that write as well as read. Their own warning is worth reading before you confirm it.',
                    'OpenAI:n mukaan oma MCP-palvelin on tarkoitettu niille, jotka ymmärtävät riskin: palvelimella voi olla myös kirjoittavia työkaluja. Lue OpenAI:n varoitus, ennen kuin vahvistat lisäyksen.'),
                note: s(l, `Use ${MODEL.chatgpt} or newer at the High reasoning level or above. A strong model makes the setup and the first conversations go right the first time.`,
                    `Käytä mallia ${MODEL.chatgpt} tai uudempaa päättelytasolla High tai korkeammalla. Vahvalla mallilla yhdistäminen ja ensimmäiset keskustelut onnistuvat kerralla.`,
                    `Usa ${MODEL.chatgpt} o un modelo más nuevo con el nivel de razonamiento High o superior. Con un modelo potente, la configuración y las primeras conversaciones salen bien al primer intento.`),
            },
            instructions: {
                where: s(l, 'Settings > Personalization > Custom instructions, in the field for what ChatGPT should know about you.',
                    'Settings > Personalization > Custom instructions, kenttään, jossa kysytään, mitä ChatGPT:n tulisi tietää sinusta.'),
            },
        },
        {
            id: 'codex',
            label: 'Codex CLI',
            mcp: {
                docs: 'https://learn.chatgpt.com/docs/extend/mcp?surface=cli',
                steps: [
                    s(l, 'Run the command below in a terminal of your own. It writes the server into ~/.codex/config.toml and opens the approval in your browser.',
                        'Aja alla oleva komento omassa terminaalissasi. Se kirjoittaa palvelimen tiedostoon ~/.codex/config.toml ja avaa hyväksynnän selaimeesi.'),
                    s(l, 'Sign in if the browser asks, approve, and leave the terminal running until it reports the login. If the browser opens nothing, run codex mcp login aimeat.',
                        'Kirjaudu, jos selain pyytää, hyväksy ja jätä terminaali käyntiin, kunnes se kertoo kirjautumisen onnistuneen. Jos selain ei avaudu, aja codex mcp login aimeat.'),
                    s(l, 'Run codex mcp list and check that the server is listed.',
                        'Aja codex mcp list ja tarkista, että palvelin on listalla.'),
                ],
                troubleshooting: [
                    s(l, 'The browser says it cannot reach 127.0.0.1: the command stopped before you approved. Nothing is lost. Run codex mcp login aimeat again and leave it running.',
                        'Selain sanoo, ettei se saa yhteyttä osoitteeseen 127.0.0.1: komento pysähtyi ennen hyväksyntää. Mitään ei menetetty. Aja codex mcp login aimeat uudelleen ja jätä se käyntiin.'),
                    s(l, 'Codex runs on another machine than your browser: run codex mcp login aimeat --no-browser, open the address it prints, approve, and paste the address your browser ends on back into the terminal.',
                        'Codex toimii eri koneella kuin selaimesi: aja codex mcp login aimeat --no-browser, avaa sen tulostama osoite, hyväksy ja liitä lopuksi selaimen osoiterivin osoite takaisin terminaaliin.'),
                    s(l, `The browser shows invalid_target: your Codex is an older one that sends no resource. Update Codex, or set oauth_resource = "${mcpUrl}" under [mcp_servers.aimeat] in the config file.`,
                        `Selain näyttää virheen invalid_target: Codexisi on vanha eikä lähetä resurssia. Päivitä Codex tai aseta oauth_resource = "${mcpUrl}" kohtaan [mcp_servers.aimeat] konfiguraatiotiedostossa.`,
                    `El navegador muestra invalid_target: tu Codex es una versión antigua que no envía el recurso. Actualiza Codex o define oauth_resource = "${mcpUrl}" en [mcp_servers.aimeat] dentro del archivo de configuración.`),
                ],
                command: `codex mcp add aimeat --url ${mcpUrl}`,
                params: [
                    { label: s(l, 'Server name', 'Palvelimen nimi'), value: 'aimeat' },
                    { label: 'URL', value: mcpUrl },
                    {
                        label: s(l, 'Config file', 'Konfiguraatiotiedosto'), value: '~/.codex/config.toml',
                        note: s(l, 'For one project only, .codex/config.toml in the project (trusted projects only).',
                            'Vain yhteen projektiin: .codex/config.toml projektissa (vain luotetut projektit).'),
                    },
                ],
                note: s(l, 'Codex CLI, the Codex extension in your editor and the ChatGPT desktop app share this configuration, so the server is added once for all three.',
                    'Codex CLI, editorin Codex-laajennus ja ChatGPT:n työpöytäsovellus käyttävät samaa konfiguraatiota, joten palvelin lisätään kerran kaikille kolmelle.'),
            },
            instructions: {
                where: s(l, 'AGENTS.md at the root of the project. Codex reads it before it starts working, and it is part of the repository.',
                    'AGENTS.md projektin juuressa. Codex lukee sen, ennen kuin aloittaa työn, ja tiedosto on osa repositoriota.'),
                docs: 'https://learn.chatgpt.com/docs/customization/overview',
            },
        },
        {
            id: 'cursor',
            label: 'Grok Build (Cursor)',
            mcp: {
                docs: 'https://docs.grok.com/build/agents-window/mcp',
                steps: [
                    s(l, 'Cursor is now called Grok Build. Use the one-click install button on this server’s connect page: it opens the app and pre-fills everything.',
                        'Cursorin nimi on nyt Grok Build. Paina asennuspainiketta tämän palvelimen yhdistämissivulla: painike avaa sovelluksen ja täyttää tiedot valmiiksi.'),
                    s(l, 'The app asks for confirmation. Accept it, and complete the sign-in in the browser.',
                        'Sovellus pyytää vahvistuksen. Hyväksy se ja vie kirjautuminen loppuun selaimessa.'),
                    s(l, 'By hand instead: save the file below as mcp.json and restart the app. The server is then listed under Customize > MCPs.',
                        'Jos teet asennuksen käsin, tallenna alla oleva tiedosto nimellä mcp.json ja käynnistä sovellus uudelleen. Palvelin näkyy sen jälkeen kohdassa Customize > MCPs.'),
                ],
                install: install('cursor',
                    s(l, 'Save it as mcp.json in the .cursor folder of your home directory, or in .cursor inside a project to keep it to that project.',
                        'Tallenna se nimellä mcp.json kotihakemistosi .cursor-kansioon, tai projektin .cursor-kansioon, jos haluat sen vain siihen projektiin.'),
                    s(l, 'Add to Grok Build (Cursor)', 'Lisää Grok Buildiin (Cursor)')),
                params: [
                    { label: s(l, 'Server name', 'Palvelimen nimi'), value: 'aimeat' },
                    {
                        label: s(l, 'Transport', 'Siirtotapa'), value: 'HTTP',
                        note: s(l, 'Streamable HTTP. The app also takes SSE and stdio; this server speaks HTTP.',
                            'Streamable HTTP. Sovellus tukee myös SSE:tä ja stdiota; tämä palvelin käyttää HTTP:tä.'),
                    },
                    { label: 'URL', value: mcpUrl },
                ],
                capability: 'plan-dependent',
                plans: s(l, 'A paid plan. Grok Build’s pages do not say whether the free plan includes MCP. Older Cursor plans continue.',
                    'Maksullinen taso. Grok Buildin sivut eivät kerro, sisältääkö ilmainen taso MCP:n. Vanhat Cursor-tilaukset jatkuvat.'),
            },
            instructions: {
                where: s(l, 'AGENTS.md at the root of the project, or Customize > Rules for a rule that applies to every project.',
                    'AGENTS.md projektin juuressa, tai Customize > Rules, jos haluat säännön, joka koskee kaikkia projekteja.'),
            },
        },
        {
            id: 'vscode',
            label: 'VS Code (Copilot)',
            mcp: {
                docs: 'https://code.visualstudio.com/docs/agent-customization/mcp-servers',
                steps: [
                    s(l, 'Open the Command Palette (Ctrl+Shift+P, on a Mac Cmd+Shift+P) and run MCP: Add Server.',
                        'Avaa komentopaletti (Ctrl+Shift+P, Macissa Cmd+Shift+P) ja aja MCP: Add Server.'),
                    s(l, 'Choose HTTP as the type, then give the values below.',
                        'Valitse tyypiksi HTTP ja anna sitten alla olevat arvot.'),
                    s(l, 'Choose Global, then Copilot Global, to make it available everywhere.',
                        'Valitse Global ja sitten Copilot Global, niin se on käytössä kaikkialla.'),
                    s(l, 'Complete the sign-in in the browser, then run Chat: Open Customizations and check the server is listed under MCP Servers.',
                        'Vie kirjautuminen loppuun selaimessa, aja sitten Chat: Open Customizations ja tarkista, että palvelin näkyy kohdassa MCP Servers.'),
                ],
                command: `code --add-mcp '{"name":"aimeat","type":"http","url":"${mcpUrl}"}'`,
                install: install('vscode',
                    s(l, 'Save it as .vscode/mcp.json in a project. For every project at once, run MCP: Open User Configuration and put the same servers block in the file it opens.',
                        'Tallenna se projektiin nimellä .vscode/mcp.json. Kaikkiin projekteihin kerralla: aja MCP: Open User Configuration ja lisää sama servers-lohko avautuvaan tiedostoon.'),
                    s(l, 'Add to VS Code', 'Lisää VS Codeen')),
                params: [
                    { label: s(l, 'Server name', 'Palvelimen nimi'), value: 'aimeat' },
                    { label: 'URL', value: mcpUrl },
                    {
                        label: s(l, 'Config file', 'Konfiguraatiotiedosto'), value: '.vscode/mcp.json',
                        note: s(l, 'Workspace scope. For your user profile, run MCP: Open User Configuration.',
                            'Workspace-taso. Omaan käyttäjäprofiiliisi: aja MCP: Open User Configuration.'),
                    },
                ],
            },
            instructions: {
                where: s(l, 'AGENTS.md at the root of the project, or .github/copilot-instructions.md, which Copilot reads in every chat in that repository.',
                    'AGENTS.md projektin juuressa, tai .github/copilot-instructions.md, jonka Copilot lukee jokaisessa kyseisen repositorion chatissa.'),
            },
        },
        {
            id: 'goose',
            label: 'goose',
            mcp: {
                docs: 'https://goose-docs.ai/docs/getting-started/using-extensions',
                steps: [
                    s(l, 'Let this server write the configuration for you: run `aimeat connect client goose --url <server URL> --owner <your handle>`. It adds the extension and keeps your token out of the file.',
                        'Anna tämän palvelimen kirjoittaa konfiguraatio puolestasi: aja `aimeat connect client goose --url <palvelimen osoite> --owner <käyttäjätunnuksesi>`. Se lisää laajennuksen ja pitää käyttöavaimesi poissa tiedostosta.'),
                    s(l, 'By hand instead: open the goose config file below and add an extension of type streamable_http with the values here.',
                        'Jos teet asennuksen käsin, avaa alla oleva goose-konfiguraatiotiedosto ja lisää siihen laajennus, jonka tyyppi on streamable_http, alla olevilla arvoilla.'),
                    s(l, 'Start a session with `goose session` and ask it what AIMEAT tools it can see.',
                        'Käynnistä istunto komennolla `goose session` ja kysy siltä, mitkä AIMEAT-työkalut se näkee.'),
                ],
                command: 'aimeat connect client goose --url <server URL> --owner <your handle>',
                params: [
                    { label: s(l, 'Extension name', 'Laajennuksen nimi'), value: 'aimeat' },
                    {
                        label: s(l, 'Type', 'Tyyppi'), value: 'streamable_http',
                        note: s(l, 'goose calls HTTP transport streamable_http. SSE is a different, older setting and does not work here.',
                            'goose kutsuu HTTP-siirtotapaa nimellä streamable_http. SSE on eri ja vanhempi asetus, eikä se toimi tässä.'),
                    },
                    { label: 'URL', value: mcpUrl },
                    {
                        label: s(l, 'Config file', 'Konfiguraatiotiedosto'),
                        value: '~/.config/goose/config.yaml',
                        note: s(l, 'On Windows the same file is under the Block/goose folder in %APPDATA%.',
                            'Windowsissa sama tiedosto on %APPDATA%-kansion Block/goose-hakemistossa.'),
                    },
                ],
                note: s(l, 'Point goose at a strong reasoning model. DeepSeek V4 Pro 0813 via OpenRouter is a good pick, with reasoning enabled.',
                    'Valitse gooseen vahva päättelymalli. Hyvä vaihtoehto on DeepSeek V4 Pro 0813 OpenRouterin kautta, päättely päällä.'),
            },
            instructions: {
                where: s(l, '.goosehints at the root of the project, which goose reads at the start of every session there. For something that should apply everywhere, use a recipe instead.',
                    '.goosehints projektin juuressa, jonka goose lukee siellä jokaisen istunnon alussa. Jos sääntö koskee kaikkea, käytä sen sijaan recipeä.'),
            },
        },
        {
            id: 'grok',
            label: 'Grok',
            mcp: {
                docs: 'https://docs.grok.com/grok/connectors',
                steps: [
                    s(l, 'Open grok.com/connectors.', 'Avaa grok.com/connectors.'),
                    s(l, 'Click New Connector and choose Custom.', 'Klikkaa New Connector ja valitse Custom.'),
                    s(l, 'Give the MCP server URL below and complete the sign-in it asks for.',
                        'Anna alla oleva MCP-palvelimen osoite ja vie pyydetty kirjautuminen loppuun.'),
                ],
                params: [
                    { label: 'Name', value: 'AIMEAT' },
                    { label: 'MCP server URL', value: mcpUrl },
                ],
                capability: 'yes',
                plans: s(l, 'Every Grok user. On Business and Enterprise, an admin adds the connector first. The server also has to be reachable from the public internet, so a server on localhost will not work here.',
                    'Kaikilla Grokin käyttäjillä. Business- ja Enterprise-tasoilla ylläpitäjä lisää konnektorin ensin. Palvelimen pitää lisäksi olla saavutettavissa julkisesta internetistä, joten localhostilla ajettava palvelin ei toimi tässä.'),
                note: s(l, 'Pick Grok’s strongest model, with reasoning on. The setup fails on the cheap default model.',
                    'Valitse Grokin vahvin malli, päättely päällä. Edullisella oletusmallilla yhdistäminen epäonnistuu.'),
            },
            instructions: {
                where: s(l, 'Open the mode menu next to the chat box, find Custom Instructions and click Customize. Applies to all your conversations.',
                    'Avaa chat-kentän vieressä oleva tilavalikko, etsi Custom Instructions ja klikkaa Customize. Koskee kaikkia keskustelujasi.'),
            },
        },
        {
            id: 'mistral',
            label: 'Mistral Le Chat (Vibe)',
            mcp: {
                docs: 'https://docs.mistral.ai/vibe/work/connectors',
                steps: [
                    s(l, 'Open Le Chat, now called Vibe, in a browser and open Connectors in the sidebar.',
                        'Avaa Le Chat, jonka nimi on nyt Vibe, selaimessa ja avaa sivupalkista Connectors.'),
                    s(l, 'Click + Add Connector and open the Custom MCP Connector tab.',
                        'Klikkaa + Add Connector ja avaa välilehti Custom MCP Connector.'),
                    s(l, 'Fill the fields with the values below and click Connect. Le Chat finds the sign-in by itself: complete it in the window that opens.',
                        'Täytä kentät alla olevilla arvoilla ja klikkaa Connect. Le Chat löytää kirjautumisen itse: vie se loppuun avautuvassa ikkunassa.'),
                    s(l, 'In a conversation, open Tools (+ or /) and turn the connector on.',
                        'Avaa keskustelussa Tools (+ tai /) ja kytke konnektori päälle.'),
                ],
                params: [
                    {
                        label: 'Connector name', value: 'aimeat',
                        note: s(l, 'No spaces or special characters.', 'Ei välilyöntejä eikä erikoismerkkejä.'),
                    },
                    { label: 'Server URL', value: mcpUrl },
                    { label: 'Description', value: '', note: s(l, 'Optional.', 'Vapaaehtoinen.') },
                ],
                plans: s(l, 'Free, Pro and Max: the account owner adds it. On a team plan an administrator adds it. This server must answer over HTTPS with a valid certificate.',
                    'Free, Pro ja Max: tilin omistaja lisää sen. Tiimitasolla sen lisää ylläpitäjä. Tämän palvelimen pitää vastata HTTPS:llä ja voimassa olevalla varmenteella.'),
            },
            instructions: {
                where: s(l, 'Context > Instructions in the sidebar. Applies to every new conversation; a Project has instructions of its own under Instructions > Customize.',
                    'Sivupalkista Context > Instructions. Koskee jokaista uutta keskustelua; projektilla on omat ohjeensa kohdassa Instructions > Customize.'),
                docs: 'https://docs.mistral.ai/vibe/work/custom-instructions',
            },
        },
        {
            id: 'lmstudio',
            label: 'LM Studio',
            mcp: {
                docs: 'https://lmstudio.ai/docs/app/mcp',
                steps: [
                    s(l, 'Open LM Studio 0.4.10 or later (earlier versions connect but cannot sign in).',
                        'Avaa LM Studio 0.4.10 tai uudempi (vanhemmat versiot muodostavat yhteyden, mutta niillä ei voi kirjautua).'),
                    s(l, 'In the Program tab of the right-hand sidebar, click Install, then Edit mcp.json.',
                        'Klikkaa oikean sivupalkin Program-välilehdellä Install ja sitten Edit mcp.json.'),
                    s(l, 'Add the server below under mcpServers and save. LM Studio loads it when the file is saved.',
                        'Lisää alla oleva palvelin kohtaan mcpServers ja tallenna. LM Studio lataa sen, kun tiedosto tallennetaan.'),
                    s(l, 'Complete the sign-in in the browser that opens, then chat with a model that can call tools.',
                        'Vie kirjautuminen loppuun avautuvassa selaimessa ja keskustele sitten mallin kanssa, joka osaa kutsua työkaluja.'),
                ],
                params: [
                    { label: s(l, 'The entry in mcp.json', 'Merkintä tiedostossa mcp.json'), value: `"aimeat": { "url": "${mcpUrl}" }` },
                    { label: s(l, 'Server name', 'Palvelimen nimi'), value: 'aimeat' },
                    { label: 'url', value: mcpUrl },
                    {
                        label: s(l, 'Config file', 'Konfiguraatiotiedosto'), value: '~/.lmstudio/mcp.json',
                        note: s(l, 'On Windows, %USERPROFILE%\\.lmstudio\\mcp.json.', 'Windowsissa %USERPROFILE%\\.lmstudio\\mcp.json.'),
                    },
                ],
                note: s(l, 'LM Studio runs the model on your own computer, so the answers are only as good as that model. Pick the largest model that runs well and calls tools.',
                    'LM Studio ajaa mallia omalla tietokoneellasi, joten vastausten laatu riippuu valitsemastasi mallista. Valitse suurin malli, joka toimii sujuvasti ja osaa kutsua työkaluja.'),
            },
            instructions: {
                where: s(l, 'The System Prompt of a chat (Ctrl+E, on a Mac Cmd+E). Save it as a preset to use it again in other chats.',
                    'Keskustelun System Prompt (Ctrl+E, Macissa Cmd+E). Tallenna se esiasetukseksi (preset), niin voit käyttää sitä muissakin keskusteluissa.'),
                docs: 'https://lmstudio.ai/docs/app/presets',
            },
        },
        {
            id: 'gemini-cli',
            label: 'Gemini CLI',
            mcp: {
                docs: 'https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md',
                steps: [
                    s(l, 'Run the command below in a terminal. -s user makes it available in all your projects; without it the server is added to the current project only.',
                        'Aja alla oleva komento terminaalissa. -s user tuo sen kaikkiin projekteihisi; ilman sitä palvelin lisätään vain nykyiseen projektiin.'),
                    s(l, 'Start gemini and type /mcp auth aimeat, then complete the sign-in in the browser.',
                        'Käynnistä gemini ja kirjoita /mcp auth aimeat, ja vie sitten kirjautuminen loppuun selaimessa.'),
                    s(l, 'Run gemini mcp list and check that the server is listed.',
                        'Aja gemini mcp list ja tarkista, että palvelin on listalla.'),
                ],
                command: `gemini mcp add -s user --transport http aimeat ${mcpUrl}`,
                params: [
                    { label: s(l, 'Server name', 'Palvelimen nimi'), value: 'aimeat' },
                    {
                        label: 'httpUrl', value: mcpUrl,
                        note: s(l, 'In ~/.gemini/settings.json the field is httpUrl. The field url means SSE, which this server does not speak.',
                            'Tiedostossa ~/.gemini/settings.json kentän nimi on httpUrl. Kenttä url tarkoittaa SSE:tä, jota tämä palvelin ei tue.'),
                    },
                ],
                plans: s(l, 'Gemini CLI works with Gemini Code Assist Standard or Enterprise, or with a paid API key. Google moved free accounts and Google AI Pro and Ultra to Antigravity CLI on 18 June 2026. There, run agy mcp add --type http aimeat and this server’s URL, then type /mcp, choose aimeat and then Authenticate.',
                    'Gemini CLI toimii Gemini Code Assist Standard- ja Enterprise-tilauksilla tai maksullisella API-avaimella. Google siirsi ilmaiset tilit sekä Google AI Pro- ja Ultra-tilaukset Antigravity CLI:hin 18.6.2026. Aja siinä agy mcp add --type http aimeat ja tämän palvelimen osoite, kirjoita sitten /mcp, valitse aimeat ja lopuksi Authenticate.'),
            },
            instructions: {
                where: s(l, 'GEMINI.md at the root of the project, which Gemini CLI reads with every prompt. For all your projects at once, ~/.gemini/GEMINI.md.',
                    'GEMINI.md projektin juuressa, jonka Gemini CLI lukee jokaisen kehotteen mukana. Kaikkiin projekteihin kerralla: ~/.gemini/GEMINI.md.'),
                docs: 'https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/gemini-md.md',
            },
        },
        // The consumer Gemini app: MCP in the United States, the prompt-driven path elsewhere
        // (Jouni's ruling, 2026-10-11). Watch `watch-gemini-kuluttajasovelluksen-mcp-euroopassa` in
        // AIMEAT CODING CENTRAL re-reads Google's page at the start of every month; when the
        // conditions change, this row and `REGION_DEPENDENT` in ai-tool-branch.ts change with them.
        {
            id: 'gemini-app',
            label: 'Gemini app (gemini.google.com)',
            mcp: {
                docs: 'https://support.google.com/gemini/answer/17209137',
                steps: [
                    s(l, 'Open gemini.google.com on a computer. Custom apps are added in the web app only; once added, they also work in the Gemini mobile app.',
                        'Avaa gemini.google.com tietokoneella. Omia sovelluksia lisätään vain verkkosovelluksessa, mutta lisäämisen jälkeen ne toimivat myös Geminin mobiilisovelluksessa.'),
                    s(l, 'Open Settings at the bottom and choose Connected Apps.',
                        'Avaa alareunasta Settings ja valitse Connected Apps.'),
                    s(l, 'Under Custom apps, enter the address below as the MCP server URL and click Next. If you have added an app before, click Add a custom app first.',
                        'Kirjoita Custom apps -kohdassa alla oleva osoite kenttään MCP server URL ja klikkaa Next. Jos olet lisännyt sovelluksen jo aiemmin, klikkaa ensin Add a custom app.'),
                    s(l, 'Complete the sign-in as the screen asks.',
                        'Vie kirjautuminen loppuun näytön ohjeiden mukaan.'),
                    s(l, 'To make Gemini use this server in a prompt, type @ and choose the app.',
                        'Kun haluat Geminin käyttävän tätä palvelinta, kirjoita kehotteeseen @ ja valitse sovellus.'),
                ],
                params: [
                    { label: 'MCP server URL', value: mcpUrl },
                    {
                        label: 'Advanced features', value: '',
                        note: s(l, 'Leave the credentials empty. This server registers the client itself (Dynamic Client Registration, RFC 7591).',
                            'Jätä tunnukset tyhjiksi. Tämä palvelin rekisteröi asiakasohjelman itse (Dynamic Client Registration, RFC 7591).'),
                    },
                ],
                capability: 'region-dependent',
                plans: s(l, 'Google offers custom apps only when you are in the United States, 18 or over, signed in with a personal Google Account (not a work or school account), using Gemini in English, with History on (the setting was called Keep Activity). Google names no paid plan for it. Anywhere else, AIMEAT gives you a ready prompt: you paste it into Gemini and bring the answer back here.',
                    'Google tarjoaa omat sovellukset vain, kun olet Yhdysvalloissa ja vähintään 18-vuotias, olet kirjautunut henkilökohtaisella Google-tilillä (et työ- tai koulutilillä), käytät Geminiä englanniksi ja History on päällä (asetuksen aiempi nimi on Keep Activity). Maksullista tasoa Google ei mainitse. Muualla AIMEAT antaa sinulle valmiin kehotteen: liität sen Geminiin ja tuot vastauksen takaisin tänne.'),
            },
            instructions: {
                where: s(l, 'A Gem: click Settings at the bottom, then Gems and New Gem, and write the instructions in its instructions box. Click Save.',
                    'Gem: klikkaa alareunasta Settings, sitten Gems ja New Gem, ja kirjoita ohjeet sen ohjekenttään. Klikkaa Save.'),
                docs: 'https://support.google.com/gemini/answer/15235603',
            },
        },
        {
            id: 'perplexity',
            label: 'Perplexity',
            mcp: {
                docs: 'https://www.perplexity.ai/help-center/en/articles/13915507-adding-custom-remote-connectors',
                steps: [
                    s(l, 'Open Plugins in the sidebar.', 'Avaa sivupalkista Plugins.'),
                    s(l, 'Click Add custom, choose Add MCP connector, and then Remote.', 'Klikkaa Add custom, valitse Add MCP connector ja sitten Remote.'),
                    s(l, 'Fill the fields with the values below, tick the box about the risk and click Add as plugin. Then click Connect and complete the sign-in.',
                        'Täytä kentät alla olevilla arvoilla, rastita riskistä kertova ruutu ja klikkaa Add as plugin. Klikkaa sitten Connect ja vie kirjautuminen loppuun.'),
                ],
                params: [
                    nameParam(),
                    { label: 'MCP Server URL', value: mcpUrl },
                    {
                        label: 'Client ID / Client Secret', value: '',
                        note: s(l, 'Leave both empty. This server registers the client itself (RFC 7591).',
                            'Jätä molemmat tyhjiksi. Tämä palvelin rekisteröi asiakasohjelman itse (RFC 7591).'),
                    },
                ],
                capability: 'plan-dependent',
                plans: s(l, 'You add it for your own account or for an Enterprise organization, where an admin first turns on Allow members to add custom connectors. Perplexity’s page does not say whether Pro or Free can add one. This server must be reachable from the public internet.',
                    'Lisäät sen omalle tilillesi tai Enterprise-organisaatioon, jossa ylläpitäjä kytkee ensin päälle asetuksen Allow members to add custom connectors. Perplexityn sivu ei kerro, voiko Pro- tai ilmaisella tasolla lisätä sellaisen. Tämän palvelimen pitää olla saavutettavissa julkisesta internetistä.'),
            },
            instructions: {
                where: s(l, 'Settings > Personalization > Custom instructions for your account; a Project has its own instructions in its settings (the gear beside its title).',
                    'Settings > Personalization > Custom instructions koko tilillesi; projektilla on omat ohjeensa sen asetuksissa (ratas otsikon vieressä).'),
                docs: 'https://www.perplexity.ai/help-center/en/articles/10352993-account-settings',
            },
        },
        {
            id: 'openclaw',
            label: 'OpenClaw',
            mcp: {
                docs: 'https://docs.openclaw.ai/cli/mcp/transports',
                steps: [
                    s(l, 'Run the command below where OpenClaw runs.', 'Aja alla oleva komento siellä, missä OpenClaw toimii.'),
                    s(l, 'Run openclaw mcp login aimeat and complete the sign-in in the browser.',
                        'Aja openclaw mcp login aimeat ja vie kirjautuminen loppuun selaimessa.'),
                ],
                command: `openclaw mcp set aimeat '{"url":"${mcpUrl}","transport":"streamable-http","auth":"oauth"}'`,
                params: [
                    { label: s(l, 'Server name', 'Palvelimen nimi'), value: 'aimeat' },
                    { label: 'url', value: mcpUrl },
                    { label: 'transport', value: 'streamable-http' },
                    { label: 'auth', value: 'oauth' },
                ],
                note: s(l, 'OpenClaw runs on your own computer or server and uses its own model; use a strong one that calls tools well.',
                    'OpenClaw toimii omalla tietokoneellasi tai palvelimellasi ja käyttää omaa malliaan; käytä vahvaa mallia, joka kutsuu työkaluja hyvin.'),
            },
            instructions: {
                where: s(l, 'AGENTS.md in the agent’s workspace (by default ~/.openclaw/workspace), which OpenClaw loads at the start of every session.',
                    'AGENTS.md agentin työtilassa (oletuksena ~/.openclaw/workspace), jonka OpenClaw lataa jokaisen istunnon alussa.'),
                docs: 'https://docs.openclaw.ai/concepts/agent-workspace',
            },
        },
        {
            id: 'copilot-studio',
            label: 'Microsoft Copilot Studio',
            mcp: {
                docs: 'https://learn.microsoft.com/en-us/microsoft-copilot-studio/mcp-add-existing-server-to-agent',
                steps: [
                    s(l, 'Open the agent in Copilot Studio and go to Tools > Add a tool > New tool > Model Context Protocol. If the page looks different, choose Open classic experience from the … menu first.',
                        'Avaa agentti Copilot Studiossa ja valitse Tools > Add a tool > New tool > Model Context Protocol. Jos sivu näyttää erilaiselta, valitse ensin …-valikosta Open classic experience.'),
                    s(l, 'Give the server URL below, choose OAuth 2.0 and Dynamic discovery, and create the tool.',
                        'Anna alla oleva palvelimen osoite, valitse OAuth 2.0 ja Dynamic discovery ja luo työkalu.'),
                    s(l, 'Sign in to this server when the connection asks, then publish the agent again.',
                        'Kirjaudu tälle palvelimelle, kun yhteys sitä pyytää, ja julkaise agentti sitten uudelleen.'),
                ],
                params: [
                    { label: 'Server name', value: 'AIMEAT' },
                    { label: 'Server URL', value: mcpUrl },
                    {
                        label: 'Authentication', value: 'OAuth 2.0: Dynamic discovery',
                        note: s(l, 'This server registers the client itself (RFC 7591).', 'Tämä palvelin rekisteröi asiakasohjelman itse (RFC 7591).'),
                    },
                ],
                capability: 'plan-dependent',
                plans: s(l, 'Access to Copilot Studio through your organization. This connects an agent you build there, not the Copilot app itself. This server must be reachable from the public internet.',
                    'Pääsy Copilot Studioon organisaatiosi kautta. Tämä yhdistää siellä rakentamasi agentin, ei itse Copilot-sovellusta. Tämän palvelimen pitää olla saavutettavissa julkisesta internetistä.'),
            },
            instructions: {
                where: s(l, 'The agent’s Overview page > Instructions > Edit. Publish the agent again for the change to apply.',
                    'Agentin Overview-sivu > Instructions > Edit. Julkaise agentti uudelleen, jotta muutos tulee voimaan.'),
                docs: 'https://learn.microsoft.com/en-us/microsoft-copilot-studio/authoring-instructions',
            },
        },
    ];
    return tools.map((tool) => {
        const quick = quickStartOf(tool.id, l);
        return quick ? { ...tool, mcp: { ...tool.mcp, quick } } : tool;
    });
}

