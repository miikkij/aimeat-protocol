/**
 * @file onboarding-rescue.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one reminder mail to a person who began to connect an AI and did not finish.
 * @structure RESCUE_FEATURE_EPOCH · RESCUE_MIN_AGE_MS · RESCUE_MAX_AGE_MS · rescueEmailContent · runMcp
 * @usage import { RESCUE_FEATURE_EPOCH } from '../home/onboarding-rescue.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from onboarding/funnel.ts unchanged (folder boundaries, phase 4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { updateRecord } from '../record-cas.js';
import { nodeContext } from '../node/context.js';
import { emailTemplateLang, outboundEmailHtml } from '../email/templates.js';
import { buildAiToolSetup } from '../ai/tool-setup.js';
import { provenOwnerAddress } from '../email/owner-mail-address.js';
import { sendMail } from '../mail-gate.js';
import { logger } from '../../utils/logger.js';
import { deactivatedSince } from '../account/deactivated.js';
import { accountsNow } from '../account/late-write.js';
import { ONBOARDING_KEYS, whileHere, writeMarkerOnce, MCP_RESCUE_SENT_KEY } from '../onboarding/markers.js';
import { FIRST_MCP_CALL_KEY } from '../onboarding/funnel.js';

/**
 * Accounts created before this feature existed are never rescued — a months-old account
 * suddenly getting "you have not connected your AI yet" would read as a data leak, not help.
 */
export const RESCUE_FEATURE_EPOCH = '2026-08-07T00:00:00Z';

const RESCUE_MIN_AGE_MS = 24 * 3600 * 1000;

const RESCUE_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

/**
 * The return message (06-koti-feed-suostumus.md). ONE message, never a series: a second reminder
 * about the same thing is already spam, and an empty reminder teaches people to ignore the sender.
 *
 * `step` is where the person actually stopped, so the message continues from there instead of
 * restarting them. A remake account gets the home; a legacy one keeps the wording it had, because
 * its screens are the ones it will actually see.
 */
function rescueEmailContent(
    config: AimeatConfig, locale: string, step: 'welcome-mat' | 'first-agent' | null,
    /** The person's profile card is published (home-state `mat.done`). */
    profileDone = false,
): { subject: string; heading: string; paragraphs: string[]; checklist: string[]; closing: string } {
    const link = `${config.baseUrl}/v1/profile?tab=mcp`;

    // ── The remake path: continue from the step they stopped on, and link straight to it. ──
    // The page the welcome-mat prompt makes is the person's profile: a one-page business card
    // written from an interview (journey-state.ts). The mail says so in those words.
    if (step) {
        const home = `${config.baseUrl}/v1/home`;
        if (locale === 'fi') {
            const byStep: Record<string, { subject: string; heading: string; body: string }> = {
                'welcome-mat': {
                    subject: 'Tee profiilisi tekoälysi kanssa',
                    heading: 'Yksi asia kesken',
                    body: 'Loit tilin, mutta profiilisi on vielä tekemättä. Profiili on yhden sivun käyntikortti: tekoälysi haastattelee sinua työstäsi ja kirjoittaa sen vastauksistasi. Vie kehote omaan tekoälykeskusteluusi ja liitä vastaus takaisin. Sen jälkeen käyntikorttisi on omassa osoitteessaan.',
                },
                'first-agent': {
                    subject: 'Yhdistä tekoälysi AIMEATiin',
                    heading: 'Yksi asia kesken',
                    body: profileDone
                        ? 'Profiilisi on valmis: käyntikortti, jonka tekoälysi kirjoitti haastattelusi pohjalta. Jäljellä on enää yksi asia: yhdistä tekoälysi agentiksi AIMEAT-tiliisi, niin se voi lukea ja kirjoittaa tietoja puolestasi.'
                        : 'Jäljellä on enää yksi asia: yhdistä tekoälysi agentiksi AIMEAT-tiliisi, niin se voi lukea ja kirjoittaa tietoja puolestasi. Tekoälysi voi myös tehdä profiilisi: se haastattelee sinua työstäsi ja kirjoittaa yhden sivun käyntikortin, jota ihmiset ja heidän tekoälynsä voivat lukea.',
                },
            };
            const c = byStep[step];
            return {
                subject: c.subject,
                heading: c.heading,
                paragraphs: [c.body, `Jatka siitä, mihin jäit: ${home}`],
                checklist: [],
                closing: 'Emme lähetä toista muistutusta.',
            };
        }
        if (locale === 'es') {
            const byStep: Record<string, { subject: string; heading: string; body: string }> = {
                'welcome-mat': {
                    subject: 'Crea tu perfil con tu IA',
                    heading: 'Falta un paso',
                    body: 'Creaste una cuenta, pero todavía no tienes perfil. Tu perfil es una tarjeta de presentación de una página: tu IA te entrevista sobre tu trabajo y la escribe con tus respuestas. Copia un prompt en el chat de tu propia IA y pega aquí la respuesta. Después, tu tarjeta tendrá su propia dirección.',
                },
                'first-agent': {
                    subject: 'Conecta tu IA a AIMEAT',
                    heading: 'Falta un paso',
                    body: profileDone
                        ? 'Tu perfil está listo: la tarjeta de presentación que tu IA escribió a partir de tu entrevista. Falta un paso: conecta tu IA como agente a tu cuenta de AIMEAT, para que pueda leer y escribir información por ti.'
                        : 'Falta un paso: conecta tu IA como agente a tu cuenta de AIMEAT, para que pueda leer y escribir información por ti. Tu IA también puede crear tu perfil: te entrevista sobre tu trabajo y escribe una tarjeta de presentación de una página que las personas y sus IA pueden leer.',
                },
            };
            const c = byStep[step];
            return {
                subject: c.subject,
                heading: c.heading,
                paragraphs: [c.body, `Continúa donde lo dejaste: ${home}`],
                checklist: [],
                closing: 'No te enviaremos otro recordatorio.',
            };
        }
        const byStep: Record<string, { subject: string; heading: string; body: string }> = {
            'welcome-mat': {
                subject: 'Make your profile with your AI',
                heading: 'One thing left',
                body: 'You created an account, and your profile is still to do. Your profile is a one-page business card: your AI interviews you about your work and writes it from your answers. You take one prompt to your own AI chat and paste the answer back. After that your card has its own address.',
            },
            'first-agent': {
                subject: 'Connect your AI to AIMEAT',
                heading: 'One thing left',
                body: profileDone
                    ? 'Your profile is up: the business card your AI wrote from your interview. There is one thing left: connect your AI as an agent to your AIMEAT account, so it can read and write things for you.'
                    : 'There is one thing left: connect your AI as an agent to your AIMEAT account, so it can read and write things for you. Your AI can also make your profile: it interviews you about your work and writes a one-page business card that people and their AIs can read.',
            },
        };
        const c = byStep[step];
        return {
            subject: c.subject,
            heading: c.heading,
            paragraphs: [c.body, `Carry on where you left off: ${home}`],
            checklist: [],
            closing: 'We will not send another reminder.',
        };
    }

    // The setup page's own line about ChatGPT plans, so the mail and the page never disagree.
    const chatgpt = `ChatGPT: ${buildAiToolSetup(config, { lang: locale }).find(t => t.id === 'chatgpt')?.mcp?.plans ?? ''}`;

    if (locale === 'fi') {
        return {
            subject: 'Tekoälyäsi ei ole vielä yhdistetty AIMEAT-tiliisi',
            heading: 'Yhteys puuttuu',
            paragraphs: [
                'Loit tilin, mutta siihen ei ole vielä yhdistetty tekoälyä. Kun yhteys on valmis, käytät koko AIMEATia siitä keskusteluohjelmasta, jota jo käytät.',
                `Ohjeet yhteyden muodostamiseen (kolme vaihetta): ${link}`,
                'Yleisimmät syyt, joiden vuoksi yhdistäminen epäonnistuu:',
            ],
            checklist: [
                'Claudessa tarvitset Pro-tason tai ylemmän: ilmaisella tilillä voi olla yksi oma konnektori, mutta sen käyttörajat eivät riitä varsinaiseen työhön.',
                chatgpt,
                'Aloita yhdistämisen jälkeen UUSI keskustelu. Jo avoinna olleessa keskustelussa työkalut eivät ole käytettävissä.',
                'Valitse työkalusi vahvin malli ja ota ajattelu käyttöön. Vahvalla mallilla yhdistäminen onnistuu kerralla.',
            ],
            closing: 'Emme lähetä toista muistutusta. Jos et halua yhdistää tekoälyä, voit jättää viestin huomiotta.',
        };
    }
    if (locale === 'es') {
        return {
            subject: 'Tu IA todavía no está conectada a tu cuenta de AIMEAT',
            heading: 'Falta la conexión',
            paragraphs: [
                'Creaste una cuenta, pero todavía no tiene ninguna IA conectada. Cuando la conexión esté lista, usarás todo AIMEAT desde el chat que ya usas.',
                `Instrucciones para la conexión (tres pasos): ${link}`,
                'Las causas más comunes de que la conexión falle:',
            ],
            checklist: [
                'Claude requiere Pro o un plan superior: una cuenta gratuita admite un conector personalizado, pero sus límites de uso no alcanzan para el trabajo real.',
                chatgpt,
                'Después de conectar, empieza una conversación NUEVA. En un chat que ya estaba abierto, las herramientas no están disponibles.',
                'Elige el modelo más potente que ofrezca tu IA y activa el razonamiento. Con un modelo potente, la conexión sale bien a la primera.',
            ],
            closing: 'No te enviaremos otro recordatorio. Si no quieres conectar una IA, puedes ignorar este correo.',
        };
    }
    return {
        subject: 'Your AI is not connected to your AIMEAT account yet',
        heading: 'Connection missing',
        paragraphs: [
            'You created an account, but no AI is connected to it yet. When the connection is ready, you use all of AIMEAT from the chat you already use.',
            `Instructions for the connection (three steps): ${link}`,
            'The most common failure points, in this order:',
        ],
        checklist: [
            'Claude needs Pro or a higher plan: a free account holds one custom connector, but its limits run out in real work.',
            chatgpt,
            'After connecting, start a NEW conversation. A chat that was already open does not get the tools.',
            'Pick the strongest model your AI offers and turn thinking on. The connection steps go right the first time on a strong model.',
        ],
        closing: 'We will not send another reminder. If you do not want to connect an AI, you can ignore it.',
    };
}

/**
 * The rescue pass. For each account created after the feature epoch, older than a day and
 * younger than a week, with a VERIFIED email, no MCP session seen and no rescue sent: send one
 * email and mark it sent. Runs as core handler 'mcp-onboarding-rescue'.
 */
export async function runMcpOnboardingRescueJob(
    config: AimeatConfig,
    storage: Storage,
    /** Test seam: freeze the clock and the epoch. Production callers pass nothing. */
    opts: { now?: number; epoch?: number } = {},
): Promise<void> {
    const email = nodeContext().email;
    if (!email || !email.enabled) return;

    const epoch = opts.epoch ?? Date.parse(RESCUE_FEATURE_EPOCH);
    const now = opts.now ?? Date.now();
    const startedAt = new Date().toISOString();
    const ghiis = await storage.listGHIIs();
    let sent = 0;

    for (const g of ghiis) {
        // Proven address only (owner-mail-address.ts): notificationEmail alone can be someone else's
        // address, and the account's level stays when the address changes.
        const to = provenOwnerAddress(g);
        if (!to) continue;
        if (g.username.startsWith('uxtest-')) continue; // measurement test accounts stay out of funnels
        const created = Date.parse(g.createdAt);
        if (!Number.isFinite(created) || created < epoch) continue;
        const age = now - created;
        if (age < RESCUE_MIN_AGE_MS || age > RESCUE_MAX_AGE_MS) continue;

        if (await storage.getMemory(g.ghii, MCP_RESCUE_SENT_KEY)) continue;
        if (await storage.getMemory(g.ghii, FIRST_MCP_CALL_KEY)) continue;
        // The footer of every email we send says "manage your notification settings in your
        // profile". Until now nothing on the server read that setting, so the sentence was not
        // true. Checked here, after eligibility and before the marker, so someone who turns
        // notifications back on is still reachable.
        const { mayEmailOwner } = await import('../onboarding/inactivity-nudge.js');
        // `true`: this pass has always run without consulting the switch, and turning it off
        // for everyone who never opened the tab is not a side effect to ship quietly.
        if (!await mayEmailOwner(storage, g.ghii, true)) continue;

        // The list was read before every mail of this pass, and each mail takes time, so the account is
        // read once more: one erased, made anew under the same name or deactivated since then gets
        // nothing, and the mail goes to the address the account has now (as onboarding/inactivity-nudge.ts does).
        const accounts = await accountsNow(storage, g.ghii, [], { startedAt });
        const account = await storage.getGHII(g.ghii);
        if (!account || !provenOwnerAddress(account) || await deactivatedSince(storage, g.ghii)) continue;

        const locale = emailTemplateLang(account.locale);
        // A remake account gets the message that continues its actual step; a legacy one keeps the
        // wording written for the screens it will actually see.
        const trackVal = (await storage.getMemory(g.ghii, ONBOARDING_KEYS.track))?.value as { track?: string } | undefined;
        let step: 'welcome-mat' | 'first-agent' | null = null;
        let profileDone = false;
        if (trackVal?.track === 'remake') {
            const { readHomeState } = await import('../home/state.js');
            const st = await readHomeState(storage, config, g.ownerName);
            // An initialized home needs no reminder at all — skip it entirely.
            if (st.initialized) continue;
            step = st.step;
            profileDone = st.mat.done;
        }
        const c = rescueEmailContent(config, locale, step, profileDone);
        const bodyHtml = c.paragraphs.map(p => `<p>${p}</p>`).join('')
            + (c.checklist.length ? `<ul>${c.checklist.map(i => `<li>${i}</li>`).join('')}</ul>` : '')
            + `<p>${c.closing}</p>`;
        const textBody = [...c.paragraphs, ...c.checklist.map(i => `- ${i}`), '', c.closing].join('\n');
        const { html, text } = outboundEmailHtml(c.heading, bodyHtml, textBody, locale);

        // Marked sent BEFORE the send, and even when the send then fails: this email must never
        // become a retry loop against an address that bounces, and of two passes at once (a manual
        // run beside a scheduled one) only the one whose marker landed sends.
        if (!await writeMarkerOnce(storage, g.ghii, MCP_RESCUE_SENT_KEY, { at: new Date().toISOString(), delivered: false }, accounts)) continue;
        const ok = await sendMail(email, { kind: 'owner', account }, { form: 'html', subject: c.subject, html, text }).then(r => r === 'sent', err => {
            logger.warn('onboarding-funnel: rescue email send failed', { owner: g.ownerName, error: String(err) });
            return false;
        });
        if (ok) {
            await whileHere(accounts, () => updateRecord(storage, g.ghii, MCP_RESCUE_SENT_KEY, v => (v ?? {}) as Record<string, unknown>,
                cur => ({ ...cur, delivered: true }), { tag: 'onboarding-funnel' }));
            sent++;
        }
    }

    if (sent > 0) logger.info(`MCP onboarding rescue: sent ${sent} email(s)`);
}
