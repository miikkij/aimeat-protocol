/**
 * @file src/services/welcome/start-message.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one message a new person gives their own AI from the home's start card
 *   (public/views/home/start-card.js): it checks the connection, acknowledges the welcome and starts
 *   the profile interview. The current home gives these as three messages (GET
 *   /v1/prompts/hello-mcp, `welcomePrompt` in public/views/home/welcome.js and the profile task in
 *   public/views/home/journey-prompts.js); the new home gives one, in the page's language.
 *
 *   The interview itself is not written here. Its questions, the record it fills and the page it
 *   makes are stage 1 of the skill aimeat-guided-journey, so this message names the skill, and a
 *   change to the interview is made in one place.
 *
 *   The connection part says what a failed call means and what an empty tool list does not mean: an
 *   AI client can load connected tools on demand, so the AI searches its tools before it says that
 *   there is no connection (the lesson in buildJourneyPrompt, 2026-09-19).
 * @structure buildStartMessage(config, { lang })
 * @usage GET /v1/prompts/hello-mcp?start=1&lang=fi (routes/prompts.ts)
 * @version-history
 *   2026-12-27 — The text is chosen by name in the code, not called by the caller's language word.
 *   v1.0.0 — 2026-12-26 — Initial (the new home, first batch).
 */
import type { AimeatConfig } from '../../config.js';
import { HELLO_MCP_KEY } from '../node-docs/hello-mcp.js';
import { WELCOME_KEY } from '../home/welcome.js';

type Lang = 'en' | 'fi' | 'es';

const PROOF_VALUE = {
    en: '{"ok": true, "at": "<the time now, ISO 8601>", "tool": "<which AI and which app you are>"}',
    fi: '{"ok": true, "at": "<aika nyt, ISO 8601>", "tool": "<mikä tekoäly ja mikä sovellus olet>"}',
    es: '{"ok": true, "at": "<la hora actual, ISO 8601>", "tool": "<qué IA y qué aplicación eres>"}',
} as const;
const ACK_VALUE = {
    en: '{"acknowledged": true, "acknowledged_at": "<the time now, ISO 8601>"}',
    fi: '{"acknowledged": true, "acknowledged_at": "<aika nyt, ISO 8601>"}',
    es: '{"acknowledged": true, "acknowledged_at": "<la hora actual, ISO 8601>"}',
} as const;

const TEXT: Record<Lang, (node: string) => string[]> = {
    fi: (node) => [
        'Puhu minulle suomea.',
        '',
        `Olen juuri ottanut käyttöön oman AIMEATin osoitteessa ${node} ja yhdistin sinut siihen. Tee nämä asiat järjestyksessä.`,
        '',
        `1. Tarkista yhteys. Jos et näe AIMEATin työkaluja, etsi ne ensin työkaluistasi ja konnektoreistasi hakusanalla "aimeat". Tallenna sitten työkalulla aimeat_memory_write avaimeen ${HELLO_MCP_KEY} arvo ${PROOF_VALUE.fi}, lue se takaisin ja kerro yhdellä virkkeellä, toimiiko yhteys. Jos työkaluja ei löydy tai kutsu epäonnistuu, näytä virheen tarkka teksti ja lopeta siihen.`,
        '2. Lue AIMEATin ohje: kutsu työkalua aimeat_handbook_get ilman parametreja. Kerro sen jälkeen muutamalla virkkeellä, mitä voit tehdä täällä puolestani.',
        `3. Kuittaa kotini tervetuloviesti: tallenna työkalulla aimeat_memory_write avaimeen ${WELCOME_KEY} arvo ${ACK_VALUE.fi}.`,
        '4. Aloita haastattelu, josta syntyy profiilini. Hae taito aimeat-guided-journey työkalulla aimeat_skill_get ja noudata sen ensimmäistä vaihetta. Kysy yksi kysymys kerrallaan. Näytä valmis sivu minulle, ennen kuin julkaiset sen, ja julkaise se vasta, kun hyväksyn sen.',
        '5. Ehdota lopuksi yhtä seuraavaa asiaa, joka sopii vastauksiini.',
    ],
    en: (node) => [
        'Talk to me in the language I use with you.',
        '',
        `I have just started using my own AIMEAT at ${node} and connected you to it. Do these things in order.`,
        '',
        `1. Check the connection. If you do not see the AIMEAT tools, first search your tools and connectors for "aimeat". Then use aimeat_memory_write to save the value ${PROOF_VALUE.en} under the key ${HELLO_MCP_KEY}, read it back, and tell me in one sentence whether the connection works. If there are no such tools, or a call fails, show me the exact error text and stop there.`,
        '2. Read the AIMEAT handbook: call aimeat_handbook_get with no arguments. Then tell me in a few sentences what you can do for me there.',
        `3. Acknowledge the welcome on my home: use aimeat_memory_write to save the value ${ACK_VALUE.en} under the key ${WELCOME_KEY}.`,
        '4. Start the interview that makes my profile. Get the skill aimeat-guided-journey with aimeat_skill_get and follow its first stage. Ask me one question at a time. Show me the finished page before you publish it, and publish it only when I approve it.',
        '5. Last, suggest one next thing that fits my answers.',
    ],
    es: (node) => [
        'Háblame en español.',
        '',
        `Acabo de empezar a usar mi propio AIMEAT en ${node} y te conecté a él. Haz esto en orden.`,
        '',
        `1. Comprueba la conexión. Si no ves las herramientas de AIMEAT, búscalas primero entre tus herramientas y conectores con la palabra "aimeat". Luego guarda con aimeat_memory_write el valor ${PROOF_VALUE.es} en la clave ${HELLO_MCP_KEY}, vuelve a leerlo y dime en una frase si la conexión funciona. Si no hay herramientas o una llamada falla, muéstrame el texto exacto del error y detente ahí.`,
        '2. Lee la guía de AIMEAT: llama a aimeat_handbook_get sin parámetros. Después cuéntame en pocas frases qué puedes hacer ahí por mí.',
        `3. Confirma el mensaje de bienvenida de mi página de inicio: guarda con aimeat_memory_write el valor ${ACK_VALUE.es} en la clave ${WELCOME_KEY}.`,
        '4. Empieza la entrevista con la que se hace mi perfil. Obtén la habilidad aimeat-guided-journey con aimeat_skill_get y sigue su primera etapa. Hazme una pregunta a la vez. Muéstrame la página terminada antes de publicarla y publícala solo cuando yo la apruebe.',
        '5. Por último, sugiéreme una sola cosa que hacer después, según mis respuestas.',
    ],
};

/** The start message in the page's language; English for any other language. */
export function buildStartMessage(config: AimeatConfig, opts: { lang?: string } = {}): string {
    // Each text is named here, never looked up by the caller's word: the word chooses, it does not call.
    const text = opts.lang === 'fi' ? TEXT.fi : opts.lang === 'es' ? TEXT.es : TEXT.en;
    return text(config.baseUrl.replace(/\/+$/, '')).join('\n');
}
