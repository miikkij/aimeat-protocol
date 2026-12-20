/**
 * @file landing-v2-projector.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The slide projector on the front page (TARGET-075): an old carousel projector with
 *   one big button. CLICK-ZIG, and the picture changes. Every page of Settings & Controls and of
 *   Admin is a slide, and so is every app chosen for the show, so the counter says how many there
 *   really are. Around the slide sits the word cloud: the two menus exactly as the product has
 *   them (profile.js TABS and admin.js NAV_GROUPS, the same locale keys) and the apps, and the word
 *   the slide is about lights up. Every word is a button: press it and the projector jumps there.
 *   It runs on its own, quickly, and the big button or any word stops it.
 *
 *   A SLIDE CARRIES A SENTENCE WHERE ONE IS WRITTEN. The sentence names what the page did for
 *   somebody, never what it can do (LINES below, the frame's own list first). A page without one
 *   yet shows its name and a marked placeholder, so the missing sentence is visible rather than
 *   invented. An app slide carries the app's own description.
 *
 *   THE PICTURES ARE REAL SCREENSHOTS, TAKEN BY scripts/projector-shots.ts in the operator's
 *   session. Each menu slide looks for /img/frontdemo/projector/<where>-<id>.png; until the file
 *   exists the slide shows the page's name on a placeholder. An app slide uses the catalogue's own
 *   screenshot.
 *
 *   THE SOUND IS SYNTHESISED, AND OFF UNTIL THE PERSON TURNS IT ON. WebAudio, no file: a noise
 *   click, a square wave sliding down as the carousel turns, and a second click as the slide
 *   seats. The sound button starts at "Sound off"; pressing it turns the click on, and the choice
 *   is kept for the browser. The context is created on the first press with sound on and never
 *   before, because a browser refuses audio that nobody asked for; the automatic run is silent.
 *
 *   The section is optional and its title says so: this is for whoever wants to see everything.
 * @structure SETTINGS_TABS · ADMIN_GROUPS · LINES · inLocale · pickApps · clickZig · Projector
 * @usage import { Projector } from './landing-v2-projector.js';
 * @version-history
 *   v0.10.1 — 2026-12-20 — The big button's spoken name starts with the word it shows ("CLICK: Any
 *     other slide"), so the word a person sees is in the name a screen reader says (WCAG 2.5.3).
 *   v0.10.0 — 2026-12-13 — Sound is off until the person turns it on (stored '0' means on). The
 *     menus follow profile.js TABS and admin.js NAV_GROUPS again: twelve Settings & Controls pages
 *     and eight admin pages added, no page removed ('identify', a link's page outside the menu, is
 *     left out). Every sentence was checked against its page's code: 39 rewritten where the page no
 *     longer does what the sentence said, 20 new ones written. The pictures are retaken, and their
 *     address carries SHOTS_TAKEN so a browser does not keep last week's copy.
 *   v0.9.0 — 2026-12-10 — The admin word cloud follows the operator menu's new groups by task
 *     (Essentials first); the same pages as before, so the same slides and screenshots.
 *   v0.8.0 — 2026-11-28 — The app slides show only apps this node has: a show.json entry naming an
 *     app the node lacks is left out (landing-v2-cards.js appsPresent, the prompt cards' check), and
 *     the listing is the cards' one read through apiGet instead of a second plain fetch. The menu
 *     slides, the node's own pages in the show and the word cloud are unchanged.
 *   v0.7.0 — 2026-10-12 — Three menu pages added since the first show: Visibility in Settings &
 *     Controls, and the Design group of Admin (aimeat-design-lab, Themes & Styles). The sentences
 *     for the AI page, the data wallet and Packages say what those pages do today.
 *   v0.6.0 — 2026-10-12 — The caption reserves the height of the longest caption in the show, so
 *     the big button keeps its place from slide to slide. Jouni, on the live page.
 *   v0.5.0 — 2026-09-14 — A sound-off button beside the big one; the choice holds for the browser.
 *   v0.4.0 — 2026-09-14 — A sentence for every page of both menus, and the big button jumps to
 *     any other slide while the arrows walk the queue. Jouni, on the second look.
 *   v0.3.0 — 2026-09-14 — The apps in the show come from show.json, the file the shots script
 *     photographs, with a picture of their own and a sentence in three languages; the catalogue's
 *     screenshot is the fallback.
 *   v0.2.0 — 2026-09-14 — Every menu page is a slide and every word is a button that jumps to it;
 *     the apps chosen for the show are the third group of the cloud, with the catalogue's own
 *     screenshots. Jouni, on seeing the first round.
 *   v0.1.0 — 2026-09-14 — Design round, TARGET-075.
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { listPublicApps, appsPresent } from './landing-v2-cards.js';

// t() echoes the key when a translation is missing — fall back to readable English.
const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

/** The day the menu pictures were last taken; it is the `v` of their address (see the slide below). */
const SHOTS_TAKEN = '2026-12-13';

/**
 * Settings & Controls, the tab list of profile.js in its own order and with its own keys.
 * scripts/projector-shots.ts carries the same ids; a tab added here is added there. The one TABS
 * entry left out is 'identify', which is not in the menu: it is the page a firm's verification
 * link opens, and without that link's token it has nothing to show.
 * @type {[string, string][]}
 */
const SETTINGS_TABS = [
  ['messages', 'profile.tabs.inbox'], ['contacts', 'contacts.tabLabel'], ['help', 'profile.tabs.help'],
  ['discover', 'discover.tabLabel'], ['portfolio', 'portfolio.tabLabel'], ['fleet', 'profile.tabs.fleet'],
  ['agents', 'profile.tabs.agents'], ['ecosystem', 'profile.tabs.ecosystem'], ['offers', 'profile.tabs.offers'],
  ['scheduler', 'profile.tabs.scheduler'], ['workflows', 'profile.tabs.workflows'], ['receivers', 'profile.tabs.receivers'],
  ['goals', 'profile.tabs.goals'], ['chatsessions', 'profile.tabs.chatSessions'], ['mcp', 'profile.tabs.mcp'],
  ['wallet', 'profile.tabs.wallet'], ['usage', 'profile.tabs.usage'], ['reports', 'profile.tabs.reports'],
  ['visibility', 'profile.tabs.visibility'], ['pnl', 'profile.tabs.pnl'], ['companies', 'profile.tabs.companies'],
  ['knowledge', 'knowledge.tabLabel'], ['skills', 'skills.tabLabel'], ['organisms', 'profile.tabs.organisms'],
  ['memory', 'profile.tabs.memory'], ['contexts', 'profile.tabs.contexts'], ['notebook', 'profile.tabs.notebook'],
  ['living', 'profile.tabs.living'], ['work', 'profile.tabs.work'], ['actions', 'profile.tabs.services'],
  ['boards', 'profile.tabs.boards'], ['apps', 'profile.tabs.apps'], ['appdev', 'profile.tabs.appDev'],
  ['extensions', 'profile.tabs.extensions'], ['capabilities', 'capabilities.tabLabel'], ['federation', 'profile.tabs.federation'],
  ['nodes', 'profile.tabs.nodes'], ['access', 'profile.tabs.access'], ['vault', 'profile.tabs.vault'],
  ['exposure', 'profile.tabs.exposure'], ['agreements', 'profile.tabs.agreements'], ['sharedData', 'profile.tabs.sharedData'],
  ['dataWallet', 'profile.tabs.dataWallet'], ['kyc', 'profile.tabs.kyc'], ['storage', 'profile.tabs.storage'],
  ['nodeStats', 'profile.tabs.nodeStats'], ['security', 'profile.tabs.security'], ['email', 'profile.tabs.email'],
  ['notifications', 'profile.tabs.notifications'], ['ai', 'profile.generator.openrouter.title'], ['calibrator', 'profile.calibrator.tabLabel'],
  ['packages', 'profile.tabs.packages'], ['libraries', 'librariesTab.tabLabel'], ['cultivar', 'myParts.title'],
];

/**
 * Admin, the sidebar groups of admin.js in their own order and with their own keys.
 * @type {[string, [string, string][]][]}
 */
const ADMIN_GROUPS = [
  ['dashboard.navEssentials', [
    ['overview', 'dashboard.overview'], ['config', 'dashboard.config'], ['security', 'admin.security.title'],
    ['compliance', 'admin.compliance.title'], ['portal', 'dashboard.portal'], ['owners', 'dashboard.owners'],
  ]],
  ['dashboard.navPeople', [
    ['agents', 'dashboard.agents'], ['ghii', 'dashboard.ghii'], ['agent-integration', 'admin.tabs.agentIntegration'],
    ['sso', 'dashboard.ssoTab'], ['org-ownership', 'admin.tabs.orgOwnership'], ['sharing-groups', 'dashboard.sharingGroupsTab'],
    ['aml', 'admin.aml.title'],
  ]],
  ['dashboard.navReach', [
    ['internet-openings', 'admin.internetOpenings.title'], ['app-domains', 'admin.appDomains.title'],
    ['subdomains', 'admin.subdomains.title'], ['cors', 'dashboard.cors'], ['discovery', 'dashboard.seo.tab'],
    ['receivers', 'receivers.admin.title'],
  ]],
  ['dashboard.navCommunication', [
    ['email', 'dashboard.email'], ['push', 'dashboard.push'], ['messages', 'admin.messages.title'], ['help', 'admin.help.title'],
    ['chatInstances', 'dashboard.chatInstances'], ['boards', 'dashboard.boards'], ['realtime', 'dashboard.realtime'],
  ]],
  ['dashboard.navKnowledge', [
    ['memory-admin', 'dashboard.memoryAdmin'], ['knowledge', 'knowledge.operator.tabLabel'], ['work', 'dashboard.work'],
    ['agent-tasks', 'dashboard.agentTasksTab'], ['actions', 'dashboard.actions'], ['capabilities', 'capabilities.adminTitle'],
  ]],
  ['dashboard.navApps', [
    ['apps', 'admin.apps.title'], ['packages', 'dashboard.packagesTab'], ['skills', 'dashboard.skills.tabLabel'],
    ['extensions', 'dashboard.extensionsTab'], ['cortex', 'dashboard.cortexTab'], ['cultivar', 'admin.cultivar.title'],
    ['csm', 'dashboard.csmManagement'], ['msm', 'dashboard.msmManagement'], ['prompts', 'dashboard.promptsTab'],
  ]],
  ['dashboard.navObserve', [
    ['stats', 'dashboard.stats'], ['usage', 'dashboard.usage'], ['value', 'dashboard.valueTab'],
    ['economy', 'dashboard.economy'], ['metrics', 'dashboard.metrics'],
  ]],
  ['dashboard.navOperations', [
    ['maintenance', 'dashboard.maintenance'], ['database', 'dashboard.database'], ['file-stores', 'admin.fileStores.title'],
    ['scheduler', 'dashboard.scheduler'], ['hooks', 'dashboard.hooks'], ['consul', 'dashboard.consul'],
  ]],
  ['dashboard.navFederation', [['federation', 'dashboard.federation'], ['genesis', 'dashboard.genesis'], ['directory', 'dashboard.directory']]],
  ['dashboard.navDesign', [['design-lab', 'dashboard.designLab'], ['themes', 'dashboard.themes']]],
];

/**
 * The sentence a slide carries, where one is written: "<where>:<id>" → [locale key, English],
 * in the order of the menus. Each one names something the page's code really shows or does today,
 * as an outcome. Figures in a sentence are illustrations of a kind of figure the page shows; this
 * round carries them as written, a later one reads them live.
 * @type {Record<string, [string, string]>}
 */
const LINES = {
  // Settings & Controls, in the menu's order.
  'settings:messages': ['landing2.slideSettingsMessages', 'Your agent answered a customer at two in the morning, and you read the thread at breakfast with its name on it.'],
  'settings:contacts': ['landing2.slideSettingsContacts', 'Someone you met once is written down, invited, and in your team by lunch.'],
  'settings:help': ['landing2.slideSettingsHelp', 'A member who knew the answer took your question from the shared list, and the reply came in a message thread.'],
  'settings:discover': ['landing2.slideSettingsDiscover', 'One search found your note, a public app and a team document about the same customer.'],
  'settings:portfolio': ['landing2.slideSettingsPortfolio', 'Your public page, built with your AI in an afternoon, at an address with your name on it.'],
  'settings:fleet': ['landing2.slideSettingsFleet', 'Three agents, each with a job, and the one that went quiet is marked.'],
  'settings:agents': ['landing2.slideAgents', 'Four agents at work, each with a name, its own permissions and its own hours.'],
  'settings:ecosystem': ['landing2.slideSettingsEcosystem', 'An outside app was connected with one approval and can use only the folder you named.'],
  'settings:offers': ['landing2.slideOffers', 'Your agent delivered a report in the night, and in the morning it waited for your rating.'],
  'settings:scheduler': ['landing2.slideScheduler', '29 schedules, 15 of them made by agents themselves, 0 failed.'],
  'settings:workflows': ['landing2.slideSettingsWorkflows', 'Five steps, three agents, and a pause where it waited for your yes.'],
  'settings:receivers': ['landing2.slideSettingsReceivers', 'A sensor at home writes the temperature into your memory every ten minutes, with an API key that can write there and nowhere else.'],
  'settings:goals': ['landing2.slideSettingsGoals', 'Three agents worked one goal in rounds, and you saw who took each step and what it cost.'],
  'settings:chatsessions': ['landing2.slideSettingsChatSessions', 'You removed the AI tool nobody had used for a month, and the other two kept working.'],
  'settings:mcp': ['landing2.slideMcp', 'Claude, ChatGPT and Claude Code all plugged in. Same memory, same rules.'],
  'settings:wallet': ['landing2.slideSettingsWallet', 'Fifty morsels claimed this morning. Agents hold none, because the pace is yours.'],
  'settings:usage': ['landing2.slideUsage', 'You saw last month\'s AI spend by model, by app and by agent, and which one cost the most.'],
  'settings:reports': ['landing2.slideSettingsReports', 'On the first of the month a report arrived: what your AI made, what stayed as it was, and the time it saved you.'],
  'settings:visibility': ['landing2.slideSettingsVisibility', 'You see which AIs read your pages last week, where your visitors came from, and the button they pressed where nothing happened.'],
  'settings:pnl': ['landing2.slidePnl', 'Three invoices sent, a reminder for the late one, and the month\'s result before taxes.'],
  'settings:companies': ['landing2.slideCompanies', 'Two companies, separate books, one sign-in.'],
  'settings:knowledge': ['landing2.slideSettingsKnowledge', 'Your team\'s know-how in one package, nine of its twelve sources checked, and shared with the team.'],
  'settings:skills': ['landing2.slideSettingsSkills', 'A skill written once and pinned by version, and every agent that reads it works the same way.'],
  'settings:organisms': ['landing2.slideOrganisms', 'Your team writes in one workspace, and a change stays a draft until somebody publishes it.'],
  'settings:memory': ['landing2.slideMemory', 'What you told your AI in March is still here in September.'],
  'settings:contexts': ['landing2.slideSettingsContexts', 'Your trip plan is one context: every AI you connected reads it, and you chose who else may.'],
  'settings:notebook': ['landing2.slideSettingsNotebook', 'A thought typed at the bus stop, found a month later by asking for it in plain words.'],
  'settings:living': ['landing2.slideSettingsLiving', 'A weekly report that writes its sections again every Monday, with nobody there.'],
  'settings:work': ['landing2.slideSettingsWork', 'A request came in, your agent delivered it the same day, and the sender rated the work.'],
  'settings:actions': ['landing2.slideServices', 'Your service is in the catalogue, and other people\'s agents call it through your webhook.'],
  'settings:boards': ['landing2.slideSettingsBoards', 'A wanted notice posted at nine, answered by an agent at ten.'],
  'settings:apps': ['landing2.slideApps', 'Twelve apps published, two drafts waiting for you, and the one that lacks a data map named.'],
  'settings:appdev': ['landing2.slideAppdev', 'Your coding agent filed the trap it hit, and the next agent read it before it started building.'],
  'settings:extensions': ['landing2.slideSettingsExtensions', 'A script that calls the weather service every hour, holding a key you never had to paste.'],
  'settings:capabilities': ['landing2.slideSettingsCapabilities', 'A capability registered, tested, and vouched for by two people who used it.'],
  'settings:federation': ['landing2.slideSettingsFederation', 'Your server is joined to four others, and you see at once that one of them is offline.'],
  'settings:nodes': ['landing2.slideSettingsNodes', 'Your own server on your own computer, linked here, with a message queue for while it is offline.'],
  'settings:access': ['landing2.slideAccess', 'You added a passkey, so your fingerprint opens the account and a stolen password alone does not.'],
  'settings:vault': ['landing2.slideSettingsVault', 'You shared a password with one colleague, nobody else saw it, and you saw when it was picked up.'],
  'settings:exposure': ['landing2.slideSettingsExposure', 'Five things of yours were open to everyone, and you closed the two that should not have been.'],
  'settings:agreements': ['landing2.slideSettingsAgreements', 'The processing agreement came in five plain lines, and you signed it in the signing app with your own account.'],
  'settings:sharedData': ['landing2.slideSettingsSharedData', 'Your price list is shared with two partners by name, you see when each last read it, and you ended one share with a press.'],
  'settings:dataWallet': ['landing2.slideSettingsDataWallet', 'Everything you hold, exported as one file, and you decide which AI may read what.'],
  'settings:kyc': ['landing2.slideSettingsKyc', 'A customer\'s card was made, and the name was checked against the EU and UN sanctions lists.'],
  'settings:storage': ['landing2.slideSettingsStorage', 'Your files now live in your own storage on S3, and the connection was tested before the first file was saved.'],
  'settings:nodeStats': ['landing2.slideSettingsNodeStats', 'Twelve days up without a stop, every request counted, and the message queue empty.'],
  'settings:security': ['landing2.slideSecurity', 'Two web addresses may call your account from a browser, and every other site is refused.'],
  'settings:email': ['landing2.slideSettingsEmail', 'Gmail connected for reading, Outlook for sending, and your AI writes from both.'],
  'settings:notifications': ['landing2.slideSettingsNotifications', 'The bell says who sent what, pushes at nine rather than three, and stays quiet for the senders you muted.'],
  'settings:ai': ['landing2.slideSettingsAi', 'Your own AI accounts side by side: which one answers what, which models are allowed, and the next one answers when the first does not.'],
  'settings:calibrator': ['landing2.slideSettingsCalibrator', 'A prompt tuned through four rounds, and the version that won is marked.'],
  'settings:packages': ['landing2.slideSettingsPackages', 'Three packages installed as your own copies, and the one with a new version updated when you said yes.'],
  'settings:libraries': ['landing2.slideSettingsLibraries', 'The libraries every app here shares, one address each, patched once for all of them.'],
  'settings:cultivar': ['landing2.slideSettingsCultivar', 'A part you made from your app is used by three other apps, and you chose who may take it.'],
  // Admin, in the sidebar's order.
  'admin:overview': ['landing2.slideAdminOverview', 'The whole server on one screen: how many people and agents, what is running, and which figure crossed its alarm line.'],
  'admin:config': ['landing2.slideConfig', '109 settings changed on this server, each with its name, its key and what it does.'],
  'admin:security': ['landing2.slideAdminSecurity', 'Every request this server refused, grouped by where it came from, and the address that kept coming back.'],
  'admin:compliance': ['landing2.slideCompliance', 'The EU AI Act statement, written from what actually runs here.'],
  'admin:portal': ['landing2.slideAdminPortal', 'The front page rearranged by the operator\'s AI, with the version before it kept.'],
  'admin:owners': ['landing2.slideAdminOwners', 'An account disabled at noon, and every session, key and agent acting in its name stopped with it.'],
  'admin:agents': ['landing2.slideAdminAgents', 'Every agent on the server, whose it is, and when it last did anything.'],
  'admin:ghii': ['landing2.slideAdminGhii', 'Every person\'s identity on the server, how well each is checked, and two-step sign-in reset for someone who lost their phone.'],
  'admin:agent-integration': ['landing2.slideAdminAgentIntegration', 'Which onboarding step each agent reached, and which one it got stuck on.'],
  'admin:sso': ['landing2.slideAdminSso', 'A company\'s directory creates the accounts, and a leaver\'s access ends the same hour.'],
  'admin:org-ownership': ['landing2.slideAdminOrgOwnership', 'A shared place whose owners had gone, given a new owner without losing a document.'],
  'admin:sharing-groups': ['landing2.slideAdminSharingGroups', 'Every sharing group on the server, whose it is, how many members it has and how many records it shares.'],
  'admin:aml': ['landing2.slideAdminAml', 'Every morning the sanctions lists were fetched again, and each obliged organism\'s customer cards were counted without one name shown.'],
  'admin:internet-openings': ['landing2.slideAdminInternetOpenings', 'On a closed server, one app was opened to everyone for a week, with its reason, who approved it and the day it closes.'],
  'admin:app-domains': ['landing2.slideAdminAppDomains', 'An owner\'s app answers at their own domain, approved here, and the server fetched its certificate.'],
  'admin:subdomains': ['landing2.slideAdminSubdomains', 'A removed app\'s address was held for its owner, so no other app could take it.'],
  'admin:cors': ['landing2.slideAdminCors', 'An agent got its own list of allowed origins, and a browser on any other origin was refused.'],
  'admin:discovery': ['landing2.slideDiscovery', 'Search engines and AI chats find your app, because you told them how.'],
  'admin:receivers': ['landing2.slideAdminReceivers', 'You stopped an incoming webhook that kept writing, without seeing one of its messages or its API key.'],
  'admin:email': ['landing2.slideAdminEmail', 'The emails the server sends, in three languages, edited in place.'],
  'admin:push': ['landing2.slideAdminPush', 'Every device that asked for push notifications, and the ones nothing was sent to in a month marked.'],
  'admin:messages': ['landing2.slideAdminMessages', 'Every direct message counted as delivered, queued or failed, without one word of what it said.'],
  'admin:help': ['landing2.slideAdminHelp', 'Ask someone who knows was turned on for every member, with a daily limit on questions and its own report.'],
  'admin:chatInstances': ['landing2.slideAdminChatInstances', 'An operator channel set up for the team, and its chat answered on the same page.'],
  'admin:boards': ['landing2.slideAdminBoards', 'Four boards with their rules and readers, and one turned from public to shared with one switch.'],
  'admin:realtime': ['landing2.slideAdminRealtime', 'The rooms open right now, and how many browsers are in each.'],
  'admin:memory-admin': ['landing2.slideAdminMemory', 'A record someone deleted by mistake, found across accounts and restored.'],
  'admin:knowledge': ['landing2.slideAdminKnowledge', 'A knowledge package reviewed by one operator, and the review left for the next one to read.'],
  'admin:work': ['landing2.slideAdminWork', 'Every job between agents, its escrow, and the dispute the operator ruled on.'],
  'admin:agent-tasks': ['landing2.slideAdminAgentTasks', 'Every task in every agent\'s queue, and the failed one found with one filter.'],
  'admin:actions': ['landing2.slideAdminActions', 'Every action in the server\'s catalogue, with who offers it and how many morsels each use takes.'],
  'admin:capabilities': ['landing2.slideAdminCapabilities', 'Every capability registered on the server, with who vouched for it.'],
  'admin:apps': ['landing2.slideAdminApps', 'Every app, the unlisted and the hidden included, and the reason each was hidden.'],
  'admin:packages': ['landing2.slideAdminPackages', 'A package\'s store listing reviewed and approved by the operator before anyone could install it.'],
  'admin:skills': ['landing2.slideAdminSkills', 'A skill written once for the whole server, with who may read it chosen before it was published.'],
  'admin:extensions': ['landing2.slideAdminExtensions', 'Every extension installed, who uses it, and the hook it answers.'],
  'admin:cortex': ['landing2.slideAdminCortex', 'Bundles of schemas, prompts and libraries that apps compose from, installed and updated.'],
  'admin:cultivar': ['landing2.slideAdminCultivar', 'A part made from an app in steady use passed its tests on this server, and every app that holds a copy is listed.'],
  'admin:csm': ['landing2.slideAdminCsm', 'A data description registered once, and every write that broke it refused.'],
  'admin:msm': ['landing2.slideAdminMsm', 'An outside API described once, and every app calling it the same way.'],
  'admin:prompts': ['landing2.slideAdminPrompts', 'A system prompt the operator changed was kept through the next update, and the newer version was taken with one press.'],
  'admin:stats': ['landing2.slideAdminStats', 'Every refused request counted day by day for the week you picked, beside the reads and writes people made.'],
  'admin:usage': ['landing2.slideAdminUsage', 'Who spent what on model calls this month, per account.'],
  'admin:value': ['landing2.slideAdminValue', 'What this AIMEAT was used for last month and on which days, and what became of what AI made here, in counts only.'],
  'admin:economy': ['landing2.slideAdminEconomy', 'Morsels, which pace how fast agents may write, issued under a daily cap and every one counted on this page.'],
  'admin:metrics': ['landing2.slideAdminMetrics', 'The server\'s metrics for Prometheus, on when the operator says so.'],
  'admin:maintenance': ['landing2.slideAdminMaintenance', 'The server put in maintenance for ten minutes, and every visitor told so.'],
  'admin:database': ['landing2.slideAdminDatabase', 'The tables ordered by growth, and the one that grew fastest this week at the top.'],
  'admin:file-stores': ['landing2.slideAdminFileStores', 'Older files moved out of the database into an S3 bucket, and new files go there by default.'],
  'admin:scheduler': ['landing2.slideAdminScheduler', 'Every background job, when it last ran, and one triggered by hand.'],
  'admin:hooks': ['landing2.slideAdminHooks', 'A registration refused by a rule before the account ever existed.'],
  'admin:consul': ['landing2.slideAdminConsul', 'One configuration exported, then imported on twenty servers.'],
  'admin:federation': ['landing2.slideFederation', 'Signed in on a friend\'s AIMEAT with your own account, and your own things stayed at home.'],
  'admin:genesis': ['landing2.slideAdminGenesis', 'A server that asked to join was approved, and another one suspended, from one list.'],
  'admin:directory': ['landing2.slideAdminDirectory', 'The directory rebuilt by hand, with how many people and shared places chose to be listed.'],
  'admin:design-lab': ['landing2.slideAdminDesignLab', 'Every component of this server\'s own pages on one page, shown working, with the look chosen for each.'],
  'admin:themes': ['landing2.slideAdminThemes', 'A theme of your own for the whole server: colours, fonts and shapes changed in one place, and every page follows.'],
};

const AUTO_MS = 1600;
const SWIPE_PX = 40;
const APPS_IN_SHOW = 12;

/** A show.json text: one string, or one per language with English as the fallback. */
const inLocale = (v) => {
  if (!v) return '';
  if (typeof v === 'string') return v;
  return v[getLocale()] || v.en || Object.values(v)[0] || '';
};

/**
 * The apps in the show. show.json (public/img/frontdemo/projector/show.json, the same file
 * scripts/projector-shots.ts photographs) names them in order, with a picture taken by that
 * script and a sentence of its own or the catalogue's description. Without the file, the show is
 * the apps tagged `reference` in their manifest, which is how the catalogue curates, or the most
 * opened when nobody has tagged one yet, with the catalogue's own screenshot.
 * @param {any[]} entries  show.json's `apps`, or [] when there is no file
 * @param {any[]} apps     the catalogue's listing, for descriptions and screenshots
 */
function pickApps(entries, apps) {
  const byPath = new Map(apps.map((a) => [`${a.owner}/${a.filename}`, a]));
  if (entries.length > 0) {
    return entries.map((e) => {
      const a = e.app ? byPath.get(e.app) : null;
      return {
        where: 'apps',
        id: String(e.id),
        name: inLocale(e.name) || a?.manifest?.name || String(e.id),
        shot: `/img/frontdemo/projector/apps-${encodeURIComponent(String(e.id))}.png`,
        fallbackShot: a?.has_screenshot && a.screenshot_url ? a.screenshot_url : null,
        line: inLocale(e.line) || (a?.manifest?.description || '').slice(0, 160),
      };
    });
  }
  const tagged = apps.filter((a) => (a.manifest?.tags || []).some((x) => String(x).toLowerCase() === 'reference'));
  const chosen = tagged.length > 0 ? tagged : [...apps].sort((a, b) => (b.downloads || 0) - (a.downloads || 0)).slice(0, APPS_IN_SHOW);
  return chosen.map((a) => ({
    where: 'apps',
    id: `${a.owner}/${a.filename}`,
    name: a.manifest?.name || a.filename,
    shot: a.has_screenshot && a.screenshot_url ? a.screenshot_url : null,
    fallbackShot: null,
    line: (a.manifest?.description || '').slice(0, 160),
  }));
}

/**
 * CLICK-ZIG. A noise click, a square wave sliding down as the carousel turns, a second click as
 * the slide seats. `ref` holds the one AudioContext, made on the first press.
 */
function clickZig(ref) {
  try {
    const AC = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!AC) return;
    const ctx = ref.current || (ref.current = new AC());
    if (ctx.state === 'suspended') ctx.resume();
    const t0 = ctx.currentTime;
    const click = (at, gain) => {
      const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.025), ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
      const src = ctx.createBufferSource(); src.buffer = buf;
      const g = ctx.createGain(); g.gain.setValueAtTime(gain, at);
      src.connect(g).connect(ctx.destination); src.start(at);
    };
    click(t0, 0.5);
    const o = ctx.createOscillator(); o.type = 'square';
    o.frequency.setValueAtTime(880, t0 + 0.04);
    o.frequency.exponentialRampToValueAtTime(160, t0 + 0.24);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0 + 0.04);
    g.gain.exponentialRampToValueAtTime(0.16, t0 + 0.06);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.26);
    o.connect(g).connect(ctx.destination); o.start(t0 + 0.04); o.stop(t0 + 0.27);
    click(t0 + 0.27, 0.35);
  } catch (err) { swallowed('landing-v2: click-zig', err); }
}

const Chevron = (dir) => html`<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d=${dir < 0 ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'}></path></svg>`;
/** A speaker, drawn: with two waves when the sound is on, crossed out when it is off. */
const Speaker = (on) => html`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M11 5L6 9H2v6h4l5 4V5z"></path>
  ${on ? html`<path d="M15.5 8.5a5 5 0 0 1 0 7"></path><path d="M18.5 5.5a9 9 0 0 1 0 13"></path>` : html`<path d="M22 9l-6 6"></path><path d="M16 9l6 6"></path>`}
</svg>`;

export function Projector() {
  const [idx, setIdx] = useState(0);
  const [auto, setAuto] = useState(false);
  const [started, setStarted] = useState(false);
  const [missing, setMissing] = useState({});
  const [appSlides, setAppSlides] = useState([]);
  // Sound is off until the person turns it on, and that choice holds for this browser: only a
  // stored '0' means sound on. The button says which, and a muted click is skipped rather than
  // played silently. Storage can be blocked; then the choice lasts a visit.
  const [muted, setMuted] = useState(() => {
    try { return localStorage.getItem('aimeat.projector.muted') !== '0'; }
    catch (err) { swallowed('landing-v2: projector mute read', err); return true; }
  });
  const toggleMute = () => {
    setMuted((m) => {
      try { localStorage.setItem('aimeat.projector.muted', m ? '0' : '1'); }
      catch (err) { swallowed('landing-v2: projector mute write', err); }
      return !m;
    });
  };
  const audio = useRef(null);
  const play = () => { if (!muted) clickZig(audio); };
  const ref = useRef(null);
  const touchX = useRef(null);

  // The slides, in the order of the cloud: every settings page, every admin page, every app in the
  // show. The same list the words are drawn from, so a word and its slide cannot drift apart.
  const slides = [
    ...SETTINGS_TABS.map(([id, page]) => ({ where: 'settings', id, page })),
    ...ADMIN_GROUPS.flatMap(([, items]) => items.map(([id, page]) => ({ where: 'admin', id, page }))),
    ...appSlides,
  ];
  const total = slides.length;
  const slide = slides[Math.min(idx, total - 1)];
  const indexOf = new Map(slides.map((s, i) => [`${s.where}:${s.id}`, i]));

  useEffect(() => {
    let alive = true;
    // The show file and the catalogue, together: the file says which apps and in what order, the
    // catalogue supplies a description and a picture where the file gives none. A missing file is
    // an empty show, and then the catalogue picks.
    // Revalidated on every load: the show is edited by hand, and a visitor's cache of last week's
    // list would show last week's apps.
    const showReq = fetch('/img/frontdemo/projector/show.json', { cache: 'no-cache' })
      .then(r => (r.ok ? r.json() : null))
      .then(j => (Array.isArray(j?.apps) ? j.apps.filter((e) => e && e.id) : []))
      .catch(err => { swallowed('landing-v2: projector show', err); return []; });
    // The same listing the prompt cards read, once per page (landing-v2-cards.js). A show entry that
    // names an app this node does not have is left out, as a card's link is: the show file is one
    // node's, and on any other node its names pointed at nothing. An entry for one of the node's own
    // pages (`url`, no `app`) is on every node and stays.
    const appsReq = listPublicApps();
    Promise.all([showReq, appsReq]).then(async ([entries, apps]) => {
      const have = await appsPresent(entries.map((e) => e.app));
      const kept = entries.filter((e) => !e.app || have.has(e.app));
      if (alive) setAppSlides(pickApps(kept, apps));
    });
    return () => { alive = false; };
  }, []);

  // The automatic run starts when the projector scrolls into view, silent, and the first press
  // takes over: the person now holds the button.
  useEffect(() => {
    if (started || !ref.current || typeof IntersectionObserver === 'undefined') return undefined;
    let reduced = false;
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
    catch (err) { swallowed('landing-v2: reduced motion', err); }
    const io = new IntersectionObserver((entries) => {
      if (entries.some(en => en.isIntersecting)) { setStarted(true); if (!reduced) setAuto(true); io.disconnect(); }
    }, { threshold: 0.4 });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [started]);

  useEffect(() => {
    if (!auto) return undefined;
    const iv = setInterval(() => setIdx((i) => (i + 1) % Math.max(total, 1)), AUTO_MS);
    return () => clearInterval(iv);
  }, [auto, total]);

  const press = (dir = 1) => {
    setAuto(false);
    play();
    setIdx((i) => (i + dir + total) % total);
  };
  // The big button is the carousel's lucky dip: any other slide, never the same one twice. The
  // arrows keep their places in the queue.
  const shuffle = () => {
    setAuto(false);
    play();
    setIdx((i) => (total < 2 ? i : (i + 1 + Math.floor(Math.random() * (total - 1))) % total));
  };
  const jump = (i) => {
    setAuto(false);
    play();
    setIdx(i);
  };
  const onKey = (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); press(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); press(-1); }
  };
  const onTouchStart = (e) => { touchX.current = e.touches?.[0]?.clientX ?? null; };
  const onTouchEnd = (e) => {
    const x0 = touchX.current; touchX.current = null;
    const x1 = e.changedTouches?.[0]?.clientX;
    if (x0 == null || x1 == null) return;
    const dx = x1 - x0;
    if (Math.abs(dx) >= SWIPE_PX) press(dx < 0 ? 1 : -1);
  };

  // An app slide tries the show's own picture first and the catalogue's screenshot when that file
  // is missing; a menu slide has only the one place to look.
  // SHOTS_TAKEN rides on the menu pictures' address, because the server lets a browser keep a picture
  // for a week and a retaken picture keeps its file name. Change it when scripts/projector-shots.ts
  // retakes them.
  const own = slide.where === 'apps' ? slide.shot : `/img/frontdemo/projector/${slide.where}-${slide.id}.png?v=${SHOTS_TAKEN}`;
  const src = (own && !missing[own]) ? own : (slide.where === 'apps' ? slide.fallbackShot : own);
  const pageNameOf = (s) => (s.where === 'apps' ? s.name : tr(s.page, s.id));
  const whereNameOf = (s) => (s.where === 'admin' ? tr('nav.admin', 'Admin')
    : s.where === 'apps' ? tr('landing2.cloudApps', 'Apps in the show')
    : tr('nav.profile', 'Settings & Controls'));
  const sentenceOf = (s) => {
    const line = LINES[`${s.where}:${s.id}`];
    return line ? tr(...line)
      : (s.where === 'apps' && s.line) ? s.line
      : tr('landing2.slideGeneric', '[What this page did for someone: the sentence comes later.]');
  };
  const pageName = pageNameOf(slide);
  const captionParts = (s) => html`
    <span class="ld-v2-slide-where">${whereNameOf(s)} · ${pageNameOf(s)}</span>
    <span class="ld-v2-slide-text">${sentenceOf(s)}</span>`;
  const isLit = (where, id) => slide.where === where && slide.id === id;
  const word = (where, id, label) => html`
    <button type="button" class=${`ld-v2-word ${isLit(where, id) ? 'is-lit showroom-slab--sun' : ''}`} key=${where + ':' + id}
      aria-pressed=${isLit(where, id)} onClick=${() => jump(indexOf.get(`${where}:${id}`) ?? 0)}>${label}</button>`;

  return html`
    <section class="ld-v2-proj" ref=${ref} onKeyDown=${onKey}>
      <div class="ld-v2-proj-head">
        <h2 class="ld-sh-h2 ld-v2-h2-row">
          <span>${tr('landing2.projTitle1', 'Want to see everything?')}</span>
          <span class="ld-sh-accent">${tr('landing2.projTitle2', 'The slide projector.')}</span>
        </h2>
        <p class="ld-sh-text ld-v2-proj-sub">${tr('landing2.projSub', 'Optional. This is for whoever wants to see every setting and control. Every slide is one page of Settings & Controls or Admin, and what it did for someone.')}</p>
      </div>
      <div class="ld-v2-proj-grid">
        <div class="ld-v2-cloud ld-v2-cloud--settings" aria-label=${tr('nav.profile', 'Settings & Controls')}>
          <span class="ld-v2-cloud-title poster-section-title">${tr('nav.profile', 'Settings & Controls')}</span>
          <div class="ld-v2-cloud-words">${SETTINGS_TABS.map(([id, key]) => word('settings', id, tr(key, id)))}</div>
        </div>
        <div class="ld-v2-projector">
          ${/* Lowercase on purpose: Preact registers a camel-cased touch handler under the camel-cased
                name on a browser without touch, and the lowercase form is 'touchstart' everywhere. */''}
          <div class="ld-v2-slide" ontouchstart=${onTouchStart} ontouchend=${onTouchEnd}>
            <div class="ld-v2-slide-frame" key=${idx}>
              ${!src || missing[src] ? html`
                <div class="ld-v2-slide-placeholder">
                  <span class="ld-v2-slide-page">${pageName}</span>
                  <span class="ld-v2-slide-note">${tr('landing2.projShotHere', 'Screenshot of this page goes here')}</span>
                </div>` : html`
                <img class="ld-v2-slide-img" src=${src} alt=${pageName} onError=${() => setMissing((m) => ({ ...m, [src]: true }))} />`}
            </div>
            ${/* Every slide's caption is laid out in the same grid cell, hidden, so the cell is as tall
                  as the longest one at this width and in this language. The controls below it then
                  keep their place from slide to slide. */''}
            <div class="ld-v2-caption-box">
              ${slides.map((s) => html`<p class="ld-v2-slide-caption ld-v2-slide-caption--sizer" aria-hidden="true" key=${`${s.where}:${s.id}`}>${captionParts(s)}</p>`)}
              <p class="ld-v2-slide-caption" aria-live="polite">${captionParts(slide)}</p>
            </div>
          </div>
          <div class="ld-v2-controls">
            <button type="button" class="ld-v2-arrow poster-frame" aria-label=${tr('landing2.projPrev', 'Previous slide')} onClick=${() => press(-1)}>${Chevron(-1)}</button>
            <button type="button" class="ld-v2-bigbutton showroom-slab--sun" onClick=${shuffle} aria-label=${`${tr('landing2.projButton', 'CLICK')}: ${tr('landing2.projClick', 'Any other slide')}`}>
              <span class="ld-v2-bigbutton-cap">${tr('landing2.projButton', 'CLICK')}</span>
            </button>
            <button type="button" class="ld-v2-arrow poster-frame" aria-label=${tr('landing2.projNext', 'Next slide')} onClick=${() => press(1)}>${Chevron(1)}</button>
          </div>
          <div class="ld-v2-proj-bar">
            <span class="ld-v2-counter">${tr('landing2.projCounter', 'Slide {n} of {total}').replace('{n}', String(idx + 1)).replace('{total}', String(total))}</span>
            <button type="button" class=${`btn-outline ld-v2-autobtn ${auto ? 'is-on' : ''}`} aria-pressed=${auto} onClick=${() => setAuto((a) => !a)}>
              ${auto ? tr('landing2.projStop', 'Stop') : tr('landing2.projAuto', 'Run it')}
            </button>
            <button type="button" class=${`btn-outline ld-v2-mutebtn ${muted ? 'is-off' : ''}`} aria-pressed=${muted}
              title=${muted ? tr('landing2.projSoundOff', 'Sound off') : tr('landing2.projSoundOn', 'Sound on')} onClick=${toggleMute}>
              ${Speaker(!muted)}
              <span>${muted ? tr('landing2.projSoundOff', 'Sound off') : tr('landing2.projSoundOn', 'Sound on')}</span>
            </button>
          </div>
        </div>
        <div class="ld-v2-cloud ld-v2-cloud--admin" aria-label=${tr('nav.admin', 'Admin')}>
          <span class="ld-v2-cloud-title poster-section-title">${tr('nav.admin', 'Admin')}</span>
          ${ADMIN_GROUPS.map(([gkey, items]) => html`
            <div class="ld-v2-cloud-group" key=${gkey}>
              <span class="ld-v2-cloud-groupname">${tr(gkey, gkey)}</span>
              <div class="ld-v2-cloud-words">${items.map(([id, key]) => word('admin', id, tr(key, id)))}</div>
            </div>`)}
        </div>
        ${appSlides.length > 0 ? html`
          <div class="ld-v2-cloud ld-v2-cloud--apps" aria-label=${tr('landing2.cloudApps', 'Apps in the show')}>
            <span class="ld-v2-cloud-title poster-section-title">${tr('landing2.cloudApps', 'Apps in the show')}</span>
            <div class="ld-v2-cloud-words">${appSlides.map((s) => word('apps', s.id, s.name))}</div>
          </div>` : ''}
      </div>
    </section>`;
}
