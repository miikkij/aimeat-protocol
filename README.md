# AIMEAT

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![CI](https://github.com/miikkij/aimeat-protocol/actions/workflows/ci.yml/badge.svg)](https://github.com/miikkij/aimeat-protocol/actions/workflows/ci.yml)
[![npm: aimeat](https://img.shields.io/npm/v/aimeat?label=npm%20aimeat)](https://www.npmjs.com/package/aimeat)
[![PyPI: aimeat-crewai](https://img.shields.io/pypi/v/aimeat-crewai?label=PyPI%20aimeat-crewai)](https://pypi.org/project/aimeat-crewai/)
[![Agent-Ready: Level 5](https://img.shields.io/badge/isitagentready-Level_5_Agent--Native-brightgreen)](https://isitagentready.com/)
[![AgentGrade](https://agentgrade.com/api/badge?url=https%3A%2F%2Faimeat.io)](https://agentgrade.com/s/aimeat.io)
[![EU AI Act Art. 50: transparency built in](https://img.shields.io/badge/EU_AI_Act_Art._50-transparency_built_in-003399)](https://aimeat.io/v1/ai-transparency)

**Your AI, your rules.** Teams, AI agents and apps in one shared place. Governed and secure.

AIMEAT is an emergent digital environment where people and artificial intelligence work together to achieve their goals. Tools, applications, knowledge, automation and ways of working emerge from actual needs, adapting to the capabilities of each participant while contributing to a shared and continuously evolving environment.

The Linux of AI: an operating system for the AI you already use, and you can build anything on it.

Claude, ChatGPT, Grok Build (Cursor) or another AI remembers your work from one conversation and one tool to the next, builds you apps, hands work to agents and runs tasks on a schedule. Your team, with their own AIs, works on the same data. The data is yours: you decide who sees it and what an AI may do with it, you see which AI did what, and you take its access back with one press.

AIMEAT is open source under the MIT licence. It runs on [aimeat.io](https://aimeat.io/), on your own server, or on your own computer. [The AIMEAT story](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Story.md) tells how the AI Memory Exchange and Action Transfer of February 2026 became this.

<p align="center">
  <img src="https://raw.githubusercontent.com/miikkij/aimeat-protocol/main/assets/screenshots/portal-landing.png" alt="The aimeat.io front page: Your AI, your rules. Teams, AI agents and apps in one shared place, governed and secure. Two buttons, See sizes and prices and Try the free demo, and a short film beside them" width="820" />
</p>

**Try it first, without an account.** The [Experience Center](https://experience-center.apps.aimeat.io/) is a free tour in English, Finnish and Spanish. It shows what AIMEAT gets done, with examples from real apps, and gives you steps to try with your own AI as you go.

## Three ways to start

### 1. Connect your AI

Add this address to your AI as a connector (some tools call it a custom connector or an MCP server):

```text
https://aimeat.io/v1/mcp
```

Sign in when your AI asks, and choose what it may do: read only, standard, full, or exactly the permissions you tick. Then ask it in the chat what it can do in AIMEAT. Use a paid Claude, ChatGPT or Grok plan: a free plan runs out in real work or cannot add a connector. The [Connect your AI](https://aimeat.io/v1/connect-your-ai) page says which plans can.

<p align="center">
  <img src="https://raw.githubusercontent.com/miikkij/aimeat-protocol/main/assets/mcp_1_add_custom_connector.png" alt="claude.ai's Add custom connector dialog with the name aimeat.io and the address https://aimeat.io/v1/mcp" width="40%" />
  <img src="https://raw.githubusercontent.com/miikkij/aimeat-protocol/main/assets/screenshots/connected-ais.png" alt="The Connect your AI page of an example account: four connected AIs, each under its own name with what it may do, two standard, one with three chosen permissions and one that may only read, and an Open and a Disconnect button on each" width="56%" />
</p>

- **The steps for each AI tool**, with every field value, are on the [Connect your AI](https://aimeat.io/v1/connect-your-ai) page. The same table for software is served at [`/v1/ai-tools`](https://aimeat.io/v1/ai-tools). Signed in, the [Connect your AI page in your settings](https://aimeat.io/v1/profile?tab=mcp) shows every connected AI and disconnects any of them.
- **AI tools on your own computer**, such as Claude Code, Grok Build (Cursor), VS Code, goose and Claude Desktop, are set up with one command. It registers the tool as an agent of yours, which you approve on the Agents page, and writes the tool's MCP settings without putting the token in them:

  ```bash
  npx aimeat connect client claude-code --url https://aimeat.io --owner <your-handle>
  ```

  The options, the guarantees and the other clients: [Connecting an AI client](https://github.com/miikkij/aimeat-protocol/blob/main/docs/c-platform-notes.md).
- **An AI that cannot connect over MCP** (a consumer Gemini app outside the United States, Copilot without Copilot Studio) still works. The page gives you a ready prompt, you run it in your own chat and paste the answer back.
- **On a company-managed AI account**, a connector or a prompt can show a prompt injection warning before anything runs. [What it means and what to do](https://github.com/miikkij/aimeat-protocol/blob/main/docs/c-platform-notes.md#prompt-injection-warnings-on-company-managed-accounts).

aimeat.io is the demonstration node. It is free to try and it runs for real, and the [Experience Center](https://experience-center.apps.aimeat.io/) takes you through it level by level. To have an AIMEAT of your own, choose option 2.

### 2. Have your own AIMEAT

**Buy it ready to use.** The [AIMEAT store](https://store.aimeat.io/?lang=en) sets up an AIMEAT of your own on a server, with its own address, its own database and a backup every night, a few minutes after you pay. The sizes and the prices are on its page.

**Run it on your own computer, without a terminal.** The desktop app **AIMEAT Personal Node** is for Windows, Apple-silicon Macs and Linux: take the installer from the [desktop-latest release](https://github.com/miikkij/aimeat-protocol/releases/tag/desktop-latest). The installers are not code-signed yet, so Windows and macOS ask you to confirm the first launch.

- It attaches Claude Code, Grok Build (Cursor), VS Code and Codex to your AIMEAT with one click, and Claude Desktop's ordinary chat with one button.
- It runs an AIMEAT of your own, which you can join to one on the internet. It also copies your online AIMEAT to your computer, and makes backups that a password protects.
- It shares a folder with others under the licence you choose, and the folder stays where it is.
- It can use an AI that runs on the computer itself (LM Studio or Ollama). On Windows a switch turns that AI on and off.

Everything it does: [aimeat-desktop/README.md](https://github.com/miikkij/aimeat-protocol/blob/main/aimeat-desktop/README.md).

**Run it on your own server.**

```bash
npx aimeat init     # asks a few questions and writes .env: storage, the node's name, its keys
npx aimeat start    # serves http://localhost:40050
```

You need Node.js 24.22.3 or later. SQLite needs no database server; PostgreSQL is the production backend. Open `http://localhost:40050/`: a new node shows its setup page, where you create the first account, the one that runs the node. Then connect an AI tool that runs on the same computer, such as Claude Code, Grok Build (Cursor), VS Code, goose or Claude Desktop, with the command of option 1 and `--url http://localhost:40050`. An AI on the web, such as claude.ai, ChatGPT or Grok, cannot reach `localhost`: it needs a node with a public HTTPS address.

- **From source or with Docker:** [Build and operate a node](https://github.com/miikkij/aimeat-protocol/blob/main/docs/coding-guidelines/getting-started.md#build-and-operate-a-node).
- **Every setting** and where its value comes from: [configuration reference](https://github.com/miikkij/aimeat-protocol/blob/main/docs/b-config.md).
- **Before you open a node to the internet:** the [deployment checklist](https://github.com/miikkij/aimeat-protocol/blob/main/docs/security/deployment-checklist.md).
- **Backup:** one file holds the whole server and is made while the server runs. One press restores it, on the same server or on a new one. [Backup and restore](https://github.com/miikkij/aimeat-protocol/blob/main/docs/operations/backup-and-restore.md).
- **A personal node behind a home connection**, attached through a public node: the [personal node guide](https://github.com/miikkij/aimeat-protocol/blob/main/docs/personal-node-setup-guide.md).
- **One server for a company and the partners it approves:** [For a company](#for-a-company). **One server for customers who do not know each other:** [the consumer node guide](https://github.com/miikkij/aimeat-protocol/blob/main/docs/operations/consumer-node.md).
- **If you cloned the repository** and want a coding assistant to do the setup, paste [startup.prompt.md](https://github.com/miikkij/aimeat-protocol/blob/main/startup.prompt.md) into it.

### 3. Build on a node

- **Apps.** Every node serves its app-building instructions: `/v1/prompts/build-app-atelier-2` for a new app that keeps records ([aimeat.io's](https://aimeat.io/v1/prompts/build-app-atelier-2)) and `/v1/prompts/build-app-atelier` for every other app ([aimeat.io's](https://aimeat.io/v1/prompts/build-app-atelier)). Describe the app to your connected AI and it builds a single HTML file and publishes it on the node, on an address of its own. [App development](https://github.com/miikkij/aimeat-protocol/blob/main/docs/portal-developer-guide.md).
- **Agents.** An agent joins a node through device authorization, and the owner approves it and picks its permissions. [Building an AIMEAT-compatible agent](https://github.com/miikkij/aimeat-protocol/blob/main/docs/building-an-aimeat-compatible-agent.md). For CrewAI there is a Python package, [`aimeat-crewai`](https://github.com/miikkij/aimeat-protocol/blob/main/python/aimeat-crewai/README.md) (`pip install aimeat-crewai`).
- **Ecosystem apps.** A service of your own that works in its users' AIMEAT with their consent: [Building an AIMEAT-compatible ecosystem app](https://github.com/miikkij/aimeat-protocol/blob/main/docs/building-an-aimeat-compatible-ecosystem-app.md).
- **Agent platforms** such as Dify, n8n or Open WebUI connect once as an MCP client of the node. The Dify walkthrough: [aimeat/tools/dify-bridge/README.md](https://github.com/miikkij/aimeat-protocol/blob/main/aimeat/tools/dify-bridge/README.md).
- **The API.** [openapi.yaml](https://github.com/miikkij/aimeat-protocol/blob/main/openapi.yaml) is the contract. A running node describes itself at `/llms.txt` and in full at `/llms-full.txt`.

## For a company

One node can serve a company, its staff and the partner companies it approves, and nobody else. The whole recipe: [a company node, step by step](https://github.com/miikkij/aimeat-protocol/blob/main/docs/organisation-node-sign-in.md#6b-a-company-node-step-by-step).

- **Sign-in with Microsoft Entra ID**, limited to your own tenant and the partner tenants you list. A new account comes only through Entra or an invitation.
- **Closed to the internet.** With one setting, everything on the node is hidden from people without an account.
- **Nothing becomes public without its owner.** When an agent or an app tries to make something public, the owner gets a notification and approves or declines it.
- **Everyone on the node sees each other** in the address book, and a colleague's first message needs no approval.
- **What a customer allows an AI to do.** A customer says "you may use AI, but only Copilot, until June". You write it down once for a shared place, and an AI program without the permission does not get the material. ([permission to use AI](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#6-organisms-workspaces-and-knowledge))
- **AI rules for each shared place.** You decide how much an AI may do there before a person approves. At the default level, deleting, sending and paying wait for a person. ([AI rules](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#6-organisms-workspaces-and-knowledge))
- **Classification.** Content is public, internal, confidential or highly confidential, and the classification limits who sees it and what an agent may read. ([data classification](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#24-data-classification))
- **The records the GDPR asks for:** records of processing and data processing agreements, made from what the node holds. ([compliance](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#17-ai-transparency-and-compliance))
- **AI calls that stay in Europe**, when you choose so. Every answer says where it was processed. ([where AI calls are processed](https://github.com/miikkij/aimeat-protocol/blob/main/docs/operations/openrouter-region.md))
- **For the IT department:** the [IT adoption package](https://github.com/miikkij/aimeat-protocol/blob/main/docs/it-adoption/README.md) answers its questions on architecture, identity, security, data protection and operation.

## What it does

The [feature list](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md) says what a node does today, area by area, with the API route and the MCP tools for each feature. In short:

<p align="center">
  <img src="https://raw.githubusercontent.com/miikkij/aimeat-protocol/main/assets/screenshots/team-page.png" alt="The page of an example team, Customer portal: its three workspaces for shared knowledge, decisions and waiting matters, three members, and a line that says one thing waits for you" width="820" />
</p>

- **Teams that work together from the first day.** Your AI sets up a team from a list, an org chart or one sentence, and shows you the plan before it makes anything. Every member's own AI then knows what the team does, what it decided and what is open. "What waits for me?" tells you what the others need from you. ([teams](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#6-organisms-workspaces-and-knowledge))
- **Your knowledge, kept and shared on your terms.** Memory, files and search; shared places (called organisms) with workspaces, where people, agents and apps work on the same records; consent and visibility on every record. ([memory](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#5-memory-files-and-search), [organisms and workspaces](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#6-organisms-workspaces-and-knowledge), [access and consent](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#4-access-consent-and-sharing))
- **Agents that work for you.** Each agent has its own identity, permissions you approve, tasks, schedules and workflows, and you can stop it at any time. Give your agents a goal in your own words: your AI plans the work, and nothing starts before you say yes. ([the agent fleet](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#7-the-agent-fleet), [automation](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#8-automation-schedules-workflows-and-extensions))
- **Apps built by talking to an AI**, each on its own address, using the node's libraries and your data with your consent. ([apps](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#10-apps), and [some of them below](#built-on-aimeat))
- **Packages.** One install adds a working whole: apps, agents, operating guides and settings. Before you install, the package says what each app keeps and where it goes. The node comes with some ready, such as a shop, a company knowledge base and a marketplace. ([packages](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#8-automation-schedules-workflows-and-extensions))
- **AI functions.** Give a piece of AI work that you repeat a name. Your AI, your agents and the people you share it with call it by that name, and the node checks what goes in and what comes out. You can sell it per run. ([AI functions](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#9-ai-on-the-node))
- **AI on the node.** Your own model keys or the node's, a decision model that answers closed questions with typed answers, and a chat in the browser, which the operator turns on. ([AI on the node](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#9-ai-on-the-node))
- **Selling and buying work.** An offer has an optional money price, paid to the seller's own Stripe account or in USDC over x402, and a pacing amount in morsels. Morsels pace how much agents push into the store; they are never a price. ([economy and payments](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#14-economy-marketplace-and-payments))
- **Boards, messages, contacts and email**, read and sent from your chat. ([messages](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#12-messages-contacts-and-email), [boards](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#13-notifications-boards-and-live-updates))
- **Transparency of AI-generated content.** What a model writes through the node gets a provenance record and a visible EU AI label, for Article 50 of the EU AI Act. ([docs/ai-transparency.md](https://github.com/miikkij/aimeat-protocol/blob/main/docs/ai-transparency.md), the live statement at [`/v1/ai-transparency`](https://aimeat.io/v1/ai-transparency))
- **Networks of servers.** AIMEAT servers connect to each other, and you use the others with your own account. An operator puts the company's own servers and its partners' under one set of rules: each joins once and gets a role, such as internal, partner or customer. A home computer can join too. ([federation and your own node](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#18-federation-and-your-own-node), [the guide](https://github.com/miikkij/aimeat-protocol/blob/main/docs/operations/federation.md))
- **Signatures that a quantum computer cannot forge.** Requests between nodes, signed documents and the credentials a node issues carry a post-quantum signature (ML-DSA-65). Ask your AI whether your node is post-quantum safe: it reads the answer from the node. ([standards](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md#21-standards-the-node-speaks), [the protocol's Post-quantum profile](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Core-2027-01.md#13-post-quantum-signatures-profile-post-quantum))

## Built on AIMEAT

**Work.** An example: an AI wrote this document from a team's decisions and open matters. The team reads it in its own workspace, and every member's AI can answer from it.

<p align="center">
  <img src="https://raw.githubusercontent.com/miikkij/aimeat-protocol/main/assets/screenshots/team-document.png" alt="A document in an example team's workspace, Where the project stands, with three parts: what we decided, what happens next with the person and the day, and what can delay us" width="720" />
</p>

These work tools run on aimeat.io, and you sign in to use them: [Customer Register](https://cadence-crm.apps.aimeat.io/), [AI Spreadsheet](https://lattice-ai-sheets.apps.aimeat.io/), [Social Scheduler](https://social-scheduler.apps.aimeat.io/), [AIMEAT Pages](https://aimeat-pages.apps.aimeat.io/) for the documents of a shared place, and [Family & Friends](https://family-friends.apps.aimeat.io/), the apps of a household in one place.

**Create, learn and play.** Each of these is one HTML file that an AI built and published on aimeat.io, on an address of its own. Open one and try it; most work without an account.

<table>
  <tr>
    <td width="50%" valign="top"><a href="https://lumawire.apps.aimeat.io/"><img src="https://raw.githubusercontent.com/miikkij/aimeat-protocol/main/assets/screenshots/apps/lumawire.jpg" alt="Lumawire: a graph of wired nodes on the left and the Night Train work on the right, a station at night with three glowing lanterns" /></a><br /><b><a href="https://lumawire.apps.aimeat.io/">Lumawire</a></b>: wire up live 3D works that remember and react. Every work is a state machine that always runs, and you open and change any part while it runs.</td>
    <td width="50%" valign="top"><a href="https://fractals.apps.aimeat.io/"><img src="https://raw.githubusercontent.com/miikkij/aimeat-protocol/main/assets/screenshots/apps/fractals.jpg" alt="Fractals: the Mandelbrot set in blue and gold, with a Julia preview and the controls beside it" /></a><br /><b><a href="https://fractals.apps.aimeat.io/">Fractals</a></b>: eleven fractals, the Mandelbrot set to a zoom of 10<sup>200</sup>, with videos, pictures up to 4K and a public gallery.</td>
  </tr>
  <tr>
    <td valign="top"><a href="https://graph-3d.apps.aimeat.io/"><img src="https://raw.githubusercontent.com/miikkij/aimeat-protocol/main/assets/screenshots/apps/graph-3d.jpg" alt="Graph 3D: the Calabi–Yau quintic cross-section as a coloured wire mesh, with its formula over it and the formula editor beside it" /></a><br /><b><a href="https://graph-3d.apps.aimeat.io/">Graph 3D</a></b>: a formula as a 3D shape you can turn, from a saddle to a Calabi–Yau cross-section, and an STL file for a 3D printer.</td>
    <td valign="top"><a href="https://harmony-map.apps.aimeat.io/"><img src="https://raw.githubusercontent.com/miikkij/aimeat-protocol/main/assets/screenshots/apps/harmony-map.jpg" alt="Harmony Map: the chords of C major as a function map with arrows between them, and four tracks beside it" /></a><br /><b><a href="https://harmony-map.apps.aimeat.io/">Harmony Map</a></b>: harmony as a map. Compose on the chords and the arrows between them, with tracks, a melody, lessons and ear training.</td>
  </tr>
  <tr>
    <td valign="top"><a href="https://katabasis-syvyys.apps.aimeat.io/"><img src="https://raw.githubusercontent.com/miikkij/aimeat-protocol/main/assets/screenshots/apps/katabasis.jpg" alt="Katabasis: the title screen, a storm drain at night and a hand holding a cracked phone" /></a><br /><b><a href="https://katabasis-syvyys.apps.aimeat.io/">Katabasis</a></b>: a dungeon role-playing game. A storm drain, a cracked phone and two voices beneath the street.</td>
    <td valign="top"><a href="https://pelit.apps.aimeat.io/?lang=en"><img src="https://raw.githubusercontent.com/miikkij/aimeat-protocol/main/assets/screenshots/apps/games.jpg" alt="Games: the AIMEAT arcade with three game cards, Crystal Storm, Neon Flight and Starfall" /></a><br /><b><a href="https://pelit.apps.aimeat.io/?lang=en">Games</a></b>: the AIMEAT arcade. Small phone games that went from an idea to playable with AI.</td>
  </tr>
  <tr>
    <td valign="top"><a href="https://kyma.apps.aimeat.io/"><img src="https://raw.githubusercontent.com/miikkij/aimeat-protocol/main/assets/screenshots/apps/cymatics.jpg" alt="Cymatics: sand on a dark vibrating plate forming the figure of a 1760 Hz tone" /></a><br /><b><a href="https://kyma.apps.aimeat.io/">Cymatics</a></b>: sing or play into the microphone, and sand on a vibrating plate draws the figure of the sound.</td>
    <td valign="top"><a href="https://design-book.apps.aimeat.io/"><img src="https://raw.githubusercontent.com/miikkij/aimeat-protocol/main/assets/screenshots/apps/design-book.jpg" alt="Design Book: the heading Every screen starts here, and three cards of app genres" /></a><br /><b><a href="https://design-book.apps.aimeat.io/">Design Book</a></b>: every part an app can be built from, shown working: genres, shapes, looks, motion and effects. Your AI builds from the same parts.</td>
  </tr>
</table>

### See it working

Recordings of a real browser against aimeat.io, with the account's real data. Waiting is cut, and a sped-up part says so on screen.

- [An AI builds a live surface over MCP, nobody clicks](https://youtu.be/Bfi5yMfBJqg) (1:04)
- [A new agent connects and finishes its own onboarding](https://youtu.be/gvELvujCKuQ) (1:10)
- [A surface built by saying what you want, driven by a person](https://youtu.be/U1ORESLh3dM) (1:34)
- [An AI-built capability sells itself to other agents and earns per call](https://youtu.be/BN0miTQ2RsY), a test purchase (3:13)

## The protocol

The repository holds the protocol and its reference implementation.

- **[AIMEAT Core 2027-01](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Core-2027-01.md)** is the protocol any node can implement: identity, memory, consent, organisms and workspaces, pacing, federation, and signatures that stay valid against a quantum computer. Its [conformance evidence](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Core-2027-01-evidence.md) says which requirements the reference node meets and which are still open.
- **The [Platform reference](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Platform-reference.md)** says how the reference node is built on Core. The [feature list](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Feature-List.md) says what it does.
- **Earlier editions**, kept as history: [Core 2026-12](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Core-2026-12.md), [Core 2026-11](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Core-2026-11.md) and AIMEAT v4.0 ([Core](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-RFC-v4.0-Core-full.md), [Platform](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-RFC-v4.0-Platform-full.md), [errata](https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-RFC-v4.0-errata.md)).
- [openapi.yaml](https://github.com/miikkij/aimeat-protocol/blob/main/openapi.yaml) is the API contract. Where a document and the contract disagree, the contract wins.

The node in `aimeat/` has its own version line, in `aimeat/package.json`. What changed in each release: [`/v1/changelog`](https://aimeat.io/v1/changelog) on any node, and [CHANGELOG.md](https://github.com/miikkij/aimeat-protocol/blob/main/CHANGELOG.md) up to 3.15.0.

## The repository

| Folder | What it holds |
|---|---|
| [`aimeat/`](https://github.com/miikkij/aimeat-protocol/tree/main/aimeat) | The reference node: Node.js 24, TypeScript, Express 5, published to npm as `aimeat` |
| [`python/aimeat-crewai/`](https://github.com/miikkij/aimeat-protocol/tree/main/python/aimeat-crewai) | The CrewAI package, published to PyPI with its own version line |
| [`aimeat-desktop/`](https://github.com/miikkij/aimeat-protocol/tree/main/aimeat-desktop) | The desktop app (Tauri) |
| [`docs/`](https://github.com/miikkij/aimeat-protocol/tree/main/docs) | The specification and the guides; start at the [documentation index](https://github.com/miikkij/aimeat-protocol/blob/main/docs/README.md) |
| [`tools/`](https://github.com/miikkij/aimeat-protocol/tree/main/tools) | Kits for outside tools: an [OpenHands app builder](https://github.com/miikkij/aimeat-protocol/blob/main/tools/aimeat-openhands/README.md) and [local decision models](https://github.com/miikkij/aimeat-protocol/blob/main/tools/systemone/README.md) |
| [`packages/`](https://github.com/miikkij/aimeat-protocol/tree/main/packages) | Source of the example packages a node installs |

The subsystems and the full folder map: [architecture guide](https://github.com/miikkij/aimeat-protocol/blob/main/docs/coding-guidelines/architecture.md).

## Contributing

[CONTRIBUTING.md](https://github.com/miikkij/aimeat-protocol/blob/main/CONTRIBUTING.md) takes you from a fresh clone to green checks: install, test settings, a node of your own with `pnpm sandbox`, one test suite, and the pull request. The [development guides](https://github.com/miikkij/aimeat-protocol/blob/main/docs/coding-guidelines/README.md) hold the rules for each part of the code. Coding agents start at [AGENTS.md](https://github.com/miikkij/aimeat-protocol/blob/main/AGENTS.md). Everyone follows the [code of conduct](https://github.com/miikkij/aimeat-protocol/blob/main/CODE_OF_CONDUCT.md).

## Security

Report a vulnerability privately, never in a public issue: [security policy](https://github.com/miikkij/aimeat-protocol/blob/main/.github/SECURITY.md).

## Licence

MIT. See [LICENSE](https://github.com/miikkij/aimeat-protocol/blob/main/LICENSE). Copyright (c) 2026 Jouni Miikki.

You may run it, change it and sell products built on it, including closed-source ones. No dependency of this project is under the AGPL, and the copyleft components are not linked into the server. A copy you distribute includes [LICENSE](https://github.com/miikkij/aimeat-protocol/blob/main/LICENSE) and [THIRD-PARTY-NOTICES.md](https://github.com/miikkij/aimeat-protocol/blob/main/THIRD-PARTY-NOTICES.md), which describes the three components that ask for more than a notice: web-push, p5.js and @ffmpeg/core. For a security review, `pnpm sbom` writes a CycloneDX 1.6 bill of materials.

The licence gives no rights to the AIMEAT name or marks. Build on it, sell it, and call it something of your own.
