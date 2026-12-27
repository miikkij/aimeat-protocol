/**
 * @file McpInstall.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The short way in: the links and files that attach this node to an AI tool without
 *   the person walking that tool's settings menu.
 *
 *   IT SITS BESIDE THE STEPS, NEVER INSTEAD OF THEM. A one-click link is blocked on a managed
 *   machine, does nothing when the client is not installed, and tells the person nothing about what
 *   is being written. The steps answer all three. So McpInstallRow renders above a tool's steps and
 *   removes none of them.
 *
 *   THE FILES CARRY NOTHING PRIVATE. This node authenticates MCP over OAuth, so the config is the
 *   endpoint address and a name. That is why these can be plain links: no token to leak, no
 *   per-person file to generate, and a `.mcp.json` a team can commit.
 *
 *   WHAT IT SHOWS COMES FROM THE NODE, not from a list here. GET /v1/ai-tools says which tools have
 *   an install link and which have a file, and a tool with neither simply does not appear in the
 *   quick row. A second list in the browser would be the drift the served table exists to prevent.
 * @structure McpInstallRow({ tool, serverName, className }) · McpQuickConnect({ serverName, guideHref, title, lead })
 * @usage
 *   import { McpQuickConnect } from '/components/McpInstall.js';
 *   html`<${McpQuickConnect} serverName=${agentName} />`
 * @version-history
 *   v1.2.2 — 2026-12-23 — The command takes the keyboard focus, to scroll it.
 *   v1.2.1 — 2026-11-15 — The heading's fallback reads "Quick setup", as en.json does.
 *   v1.2.0 — 2026-09-29 — AppOffer: the desktop app beside the steps it replaces, from
 *     `install.app`, with the person's own platform first. Once per quick-connect card, once per
 *     tool row in the setup guide.
 *   2026-09-24 -- The command's Copy is the underlined action link (Jouni's decision "Panel action").
 *   2026-09-13 -- Let the caller compose the install row's shared poster shape by class.
 *   v1.1.0 — 2026-09-02 — The double-click install scripts (`install.scripts`, GET /v1/connect/install)
 *     render beside the one-click links, in the setup guide and in the quick row alike.
 *   v1.0.0 — 2026-08-27 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { CopyButton } from '/components/CopyButton.js';
import { useAiTools } from '/views/profile/ai-tool-setup.js';
import { ownPlatform } from '/js/desktop-download.js';

const html = htm.bind(h);
// t() echoes the key when a translation is missing — fall back to readable English.
const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

/**
 * The download address for one tool's config file, with the server name the caller wants.
 *
 * The name is what the server appears under in the client's own list. On an agent's page it is that
 * agent's name, so a person running several of them can tell the entries apart. The node sanitizes
 * it either way; this only has to encode it.
 */
function fileUrl(file, serverName) {
  if (!file?.url) return '';
  if (!serverName) return file.url;
  const sep = file.url.includes('?') ? '&' : '?';
  return `${file.url}${sep}name=${encodeURIComponent(serverName)}`;
}

/**
 * The desktop app, offered beside the steps it makes unnecessary: it finds the AI tools on the
 * computer and attaches them with one click. The words and the fixed download addresses come from
 * the node (services/ai/internal/desktop-app-offer.ts); this only orders the downloads so the person's own
 * platform comes first, and draws that one as the primary action when the surface asks for one.
 */
function AppOffer({ app, primary = false }) {
  const mine = ownPlatform();
  const ordered = [...(app.downloads ?? [])].sort((a, b) => Number(b.os === mine) - Number(a.os === mine));
  return html`
    <div class="mcpi-oneclick">
      <span class="mcpi-cmd-label">${app.label}</span>
      ${ordered.map((d) => html`
        <a key=${d.os} class=${primary && d.os === mine ? 'btn-primary btn-sm' : 'btn-outline btn-sm'} href=${d.url}>${d.label}</a>`)}
    </div>
    <span class="mcpi-note">${app.note}</span>`;
}

/** Every tool the node says can be attached by a link or a file, in the table's own order. */
function withInstall(tools) {
  return (tools ?? []).filter((tool) => tool?.mcp?.install?.link || tool?.mcp?.install?.file || tool?.mcp?.install?.scripts?.length);
}

/**
 * One tool's short way in, for the setup guide. Renders nothing for a tool that has neither, which
 * is most of them: a chat app is attached through its own connector form and there is no file.
 */
export function McpInstallRow({ tool, serverName, className = '' }) {
  const install = tool?.mcp?.install;
  if (!install || (!install.link && !install.file && !install.scripts?.length)) return null;

  return html`
    <div class=${`mcpi mcpi--tool ${className}`}>
      <div class="mcpi-head">${tr('mcpInstall.title', 'Quick setup')}</div>
      ${install.link ? html`
        <div class="mcpi-oneclick">
          <a class="btn-primary btn-sm" href=${install.link.href}>${install.link.label}</a>
          <span class="mcpi-note">${install.link.note}</span>
        </div>` : null}
      ${(install.scripts ?? []).map((sc) => html`
        <div class="mcpi-oneclick" key=${sc.os}>
          <a class="btn-primary btn-sm" href=${fileUrl(sc, serverName)} download=${sc.filename}>${sc.label}</a>
          <span class="mcpi-note">${sc.note}</span>
        </div>`)}
      ${install.file ? html`
        <div class="mcpi-file">
          <a class="btn-outline btn-sm" href=${fileUrl(install.file, serverName)} download=${install.file.filename}>
            ${install.file.label}
          </a>
          <span class="mcpi-note">${install.file.where}</span>
        </div>` : null}
      ${install.app ? html`<${AppOffer} app=${install.app} />` : null}
    </div>`;
}

/**
 * The whole short way in, for a surface that is not the setup guide: the home when nothing is
 * connected, and an agent that has not been attached to anything yet.
 *
 * It draws the one-click links first, then the terminal one-liners, then the files, because that is
 * the order of how little the person has to do. Renders nothing until the table arrives.
 *
 * A TITLE MEANS THIS IS THE PAGE'S MAIN ASK, and the buttons are drawn as primary. Without one it
 * is an aside beside work that is already done — the same agent on a second machine — and two solid
 * primary buttons there shout over the connection status they sit under. Same component, one rule.
 *
 * @param {{ serverName?: string, guideHref?: string, title?: string, lead?: string }} props
 */
export function McpQuickConnect({ serverName, guideHref = '/v1/profile?tab=mcp', title, lead }) {
  const tools = useAiTools();
  const installable = withInstall(tools);
  if (!installable.length) return null;

  const links = installable.filter((tool) => tool.mcp.install.link);
  const files = installable.filter((tool) => tool.mcp.install.file);
  const scripts = installable.flatMap((tool) => (tool.mcp.install.scripts ?? []).map((sc) => ({ tool, sc })));
  const commands = installable.filter((tool) => tool.mcp.command && !tool.mcp.install.link);
  // One offer for the whole card: the app attaches every tool it knows, so it is not repeated per tool.
  const app = installable.find((tool) => tool.mcp.install.app)?.mcp.install.app;
  const emphasis = title ? 'btn-primary btn-sm' : 'btn-outline btn-sm';

  return html`
    <div class="mcpi mcpi--quick">
      ${title ? html`<div class="mcpi-title">${title}</div>` : null}
      ${lead ? html`<p class="mcpi-lead">${lead}</p>` : null}

      ${links.length || scripts.length ? html`
        <div class="mcpi-oneclick">
          ${links.map(tool => html`
            <a key=${tool.id} class=${emphasis} href=${tool.mcp.install.link.href}>
              ${tool.mcp.install.link.label}
            </a>`)}
          ${scripts.map(({ tool, sc }) => html`
            <a key=${tool.id + sc.os} class=${emphasis} href=${fileUrl(sc, serverName)} download=${sc.filename} title=${sc.note}>
              ${sc.label}
            </a>`)}
        </div>` : null}

      ${app ? html`<${AppOffer} app=${app} primary=${!!title} />` : null}

      ${commands.map(tool => html`
        <div class="mcpi-cmd" key=${tool.id}>
          <span class="mcpi-cmd-label">${tool.label}</span>
          <code class="mcpi-cmd-text" tabindex="0">${tool.mcp.command}</code>
          <${CopyButton} text=${tool.mcp.command} className="poster-action"
            label=${tr('common.copy', 'Copy')} copiedLabel=${tr('common.copied', 'Copied')} />
        </div>`)}

      ${files.length ? html`
        <div class="mcpi-files">
          <span class="mcpi-files-label">${tr('mcpInstall.filesLabel', 'Or save the configuration file:')}</span>
          ${files.map(tool => html`
            <a key=${tool.id} class="mcpi-file-link" href=${fileUrl(tool.mcp.install.file, serverName)}
              download=${tool.mcp.install.file.filename}
              title=${tool.mcp.install.file.where}>
              ${tool.label} <code>${tool.mcp.install.file.filename}</code>
            </a>`)}
        </div>` : null}

      <a class="mcpi-more" href=${guideHref}>
        ${tr('mcpInstall.more', 'Other tools and full instructions')} →
      </a>
    </div>`;
}

export default McpQuickConnect;
