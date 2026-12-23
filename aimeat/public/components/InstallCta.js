/**
 * @file InstallCta.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's own "install this as an app" suggestion — the browser never makes one.
 *
 *   Rendered where a person already is (Home, the chat): a small dismissible card offering the
 *   browser's real install dialog through the offer held by /js/install-prompt.js. On iOS, where
 *   no such offer exists, the card explains Share → Add to Home Screen instead. Where there is
 *   neither an offer nor an iOS path (desktop Firefox), it renders nothing: instructions that end
 *   nowhere are worse than silence.
 * @structure InstallCta({ compact, id, title, body }) — compact drops the body line for tight surfaces
 *   (chat); id, title and body for a page that installs as an app of its own (installAs, the App Catalog).
 * @usage import { InstallCta } from '/components/InstallCta.js';  html`<${InstallCta} />`
 * @version-history
 *   v1.5.0 — 2026-11-14 — `id`, `title`, `body`: the App Catalog offers itself as an app of its own,
 *     with its own words and its own "not now" (install-prompt.js installAs). Additive.
 *   v1.4.0 — 2026-11-01 — On a node the store sold, the body says what the buyer gets in plain words
 *     (install.bodyBuyer), not "jaot" (Jouni's review of v34).
 *   v1.3.0 — 2026-10-31 — On a node the store sold, the title names the buyer's own AIMEAT, not
 *     AIMEAT.IO, which is a different place (install.titleBuyer; seen on the v32 Home shot).
 *   v1.2.0 — 2026-09-24 — "Not now" is the action link's text tone (Jouni's decision "Dismiss").
 *   v1.1.0 — 2026-09-24 — Install is the underlined action link (Jouni's decision "Panel action").
 *   v1.0.0 — 2026-08-16 — Initial: prompt-backed card + iOS hint + per-browser dismissal.
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { customerNode } from '/js/site.js';
import {
    installAvailable, isInstalled, isIos, promptInstall, onInstallChange,
    dismissInstall, installDismissed,
} from '/js/install-prompt.js';

const html = htm.bind(h);
const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

export function InstallCta({ compact = false, id, title, body }) {
    const [, bump] = useState(0);
    useEffect(() => onInstallChange(() => bump((n) => n + 1)), []);

    if (isInstalled() || installDismissed(id)) return null;
    const offer = installAvailable();
    const ios = isIos();
    if (!offer && !ios) return null;

    const install = async () => {
        await promptInstall();
        // Declining the browser dialog counts as an answer too: the card stops asking either way.
        dismissInstall(id);
    };

    return html`
        <div class="install-cta ${compact ? 'install-cta--compact' : ''}" role="note">
            <div class="install-cta-text">
                <span class="install-cta-title">${title || (customerNode()
                    ? tr('install.titleBuyer', 'Install your AIMEAT as an app')
                    : tr('install.title', 'Install AIMEAT.IO as an app'))}</span>
                ${!compact && html`<span class="install-cta-body">
                    ${offer
                        ? body || (customerNode()
                            ? tr('install.bodyBuyer', 'You get AIMEAT as its own icon on your phone or desktop.')
                            : tr('install.body', 'The installed app opens in its own window, shows the number of unread messages on its icon and sends what you share straight to your chat.'))
                        : tr('install.iosBody', 'On iPhone and iPad: open the Share menu and choose "Add to Home Screen".')}
                </span>`}
                ${compact && !offer && html`<span class="install-cta-body">
                    ${tr('install.iosBody', 'On iPhone and iPad: open the Share menu and choose "Add to Home Screen".')}
                </span>`}
            </div>
            <div class="install-cta-actions">
                ${offer && html`<button type="button" class="poster-action install-cta-install"
                    onClick=${install}>${tr('install.install', 'Install')}</button>`}
                <button type="button" class="poster-action poster-action--text install-cta-dismiss"
                    onClick=${() => dismissInstall(id)}>${tr('install.notNow', 'Not now')}</button>
            </div>
        </div>
    `;
}
