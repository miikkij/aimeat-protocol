/**
 * @file src/services/ai/tool-setup-quick.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The short form of the setup table (tool-setup.ts) for the AI chats that the new home's
 *   start card offers: one line on which plan can connect, and three steps. The full steps, every
 *   field's value and what to do when it fails stay in the table; the card opens them behind one row.
 *
 *   It is beside the table and not in the page's locale files, because both forms name the same
 *   buttons of the same vendor pages: a vendor that moves a button is corrected here and there in
 *   one change. A tool without an entry has no short form.
 * @structure ToolQuickStart · quickStartOf(id, lang)
 * @usage mcp.quick on a tool of GET /v1/ai-tools (tool-setup.ts buildAiToolSetup)
 * @version-history
 *   v1.0.1 — 2027-01-02 — The steps and plans as the vendors' pages have them now.
 *   v1.0.0 — 2026-12-26 — Initial: claude.ai, ChatGPT and Grok (the new home, first batch).
 */

/** The short form of one tool's setup, in the reader's language. */
export interface ToolQuickStart {
    /** The name a person calls the AI, as the card's button shows it. */
    name: string;
    /** Which plan can connect, in one or two sentences. */
    plan: string;
    /** Open the place, add the address, start a new conversation. */
    steps: string[];
}

type Words = Record<'en' | 'fi' | 'es', { plan: string; steps: string[] }>;

const LAST_STEP = {
    en: 'Open a new conversation and paste the message into it.',
    fi: 'Avaa uusi keskustelu ja liitä siihen viesti.',
    es: 'Abre una conversación nueva y pega el mensaje.',
};

const QUICK: Record<string, { name: string } & Words> = {
    'claude-web': {
        name: 'Claude',
        en: {
            plan: 'Claude Pro or a higher plan connects here. With a free AI you copy a message and bring the answer back.',
            steps: ['In Claude, open Customize and then Connectors.', 'Choose Add and Add custom connector, paste this address and sign in here when it asks.', LAST_STEP.en],
        },
        fi: {
            plan: 'Claude Pro tai sitä laajempi tilaus yhdistetään tänne. Ilmaisella tekoälyllä kopioit viestin ja tuot vastauksen takaisin.',
            steps: ['Avaa Claudessa Customize ja sieltä Connectors.', 'Valitse Add ja Add custom connector, liitä tämä osoite ja kirjaudu tänne, kun se pyytää.', LAST_STEP.fi],
        },
        es: {
            plan: 'Claude Pro o un plan superior se conecta aquí. Con una IA gratuita copias un mensaje y traes la respuesta.',
            steps: ['En Claude, abre Customize y luego Connectors.', 'Elige Add y Add custom connector, pega esta dirección e inicia sesión aquí cuando lo pida.', LAST_STEP.es],
        },
    },
    chatgpt: {
        name: 'ChatGPT',
        en: {
            plan: 'ChatGPT Business, Enterprise and Edu connect here. OpenAI does not say whether other plans can. If yours cannot, choose "Free or other".',
            steps: ['Open chatgpt.com/plugins in a browser.', 'Choose + and Add custom MCP server. Paste this address, choose OAuth, and create and install the plugin.', LAST_STEP.en],
        },
        fi: {
            plan: 'ChatGPT Business, Enterprise ja Edu yhdistetään tänne. OpenAI ei kerro, onnistuuko se muilla tilauksilla. Jos sinun tilauksellasi se ei onnistu, valitse Ilmainen tai muu.',
            steps: ['Avaa selaimessa chatgpt.com/plugins.', 'Valitse + ja Add custom MCP server. Liitä tämä osoite, valitse OAuth, luo lisäosa ja asenna se.', LAST_STEP.fi],
        },
        es: {
            plan: 'ChatGPT Business, Enterprise y Edu se conectan aquí. OpenAI no dice si otros planes pueden. Si el tuyo no puede, elige "Gratuita u otra".',
            steps: ['Abre chatgpt.com/plugins en un navegador.', 'Elige + y Add custom MCP server. Pega esta dirección, elige OAuth, y crea e instala el plugin.', LAST_STEP.es],
        },
    },
    grok: {
        name: 'Grok',
        en: {
            plan: 'Grok connects here on every plan. On Business and Enterprise an administrator adds the connector first.',
            steps: ['Open grok.com/connectors.', 'Choose New Connector and Custom, and paste this address.', LAST_STEP.en],
        },
        fi: {
            plan: 'Grok yhdistetään tänne kaikilla tilauksilla. Business- ja Enterprise-tilauksissa ylläpitäjä lisää konnektorin ensin.',
            steps: ['Avaa grok.com/connectors.', 'Valitse New Connector ja Custom ja liitä tämä osoite.', LAST_STEP.fi],
        },
        es: {
            plan: 'Grok se conecta aquí con cualquier plan. En Business y Enterprise, un administrador agrega antes el conector.',
            steps: ['Abre grok.com/connectors.', 'Elige New Connector y Custom, y pega esta dirección.', LAST_STEP.es],
        },
    },
};

/** The short form of one tool, or undefined when it has none. */
export function quickStartOf(id: string, lang: 'en' | 'fi' | 'es'): ToolQuickStart | undefined {
    const tool = QUICK[id];
    return tool ? { name: tool.name, ...tool[lang] } : undefined;
}
