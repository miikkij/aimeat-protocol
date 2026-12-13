/**
 * @file public/views/surface/block-map.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Block id to the component that draws it. The other half of the registry declared in
 *   src/services/surface-layout/, and the only place the two halves meet.
 *
 *   THIS FILE IS ONE OF A PAIR, AND THE PAIR IS CHECKED BY INVOCATION. A block declared on the
 *   server with nothing here is a block an operator can add that renders nothing; an entry here with
 *   no declaration is a component no layout can ever reach. test/unit/surface-block-parity.test.ts
 *   calls blockFor() for every declared id and mounts what comes back, rather than reading either
 *   file's source — this repo learned inside an hour that a source scan is wrong in both directions.
 *
 *   Every value is a LOADER, not a component, so a page pulls in only what it actually shows: a
 *   member's home never loads the front page's app wall.
 * @structure BLOCKS · blockFor
 * @usage const load = BLOCKS['home.feed']; const Component = await load();
 * @version-history
 *   v1.8.0 — 2026-12-13 — home.package-start (where each package installed for the person starts).
 *   v1.7.0 — 2026-11-25 — home.waiting (Waiting for you: one list of everything that waits).
 *   v1.6.0 — 2026-11-14 — home.teams (Your teams, team setup T15).
 *   v1.5.0 — 2026-11-14 — home.ask (Who knows?, Ask someone who knows).
 *   v1.4.0 — 2026-09-15 — home.own-aimeat.
 *   v1.3.0 — 2026-09-14 — The seven blocks of the message frame's front page (TARGET-075).
 *   v1.2.0 — 2026-08-28 — The six showroom blocks of the front page.
 *   v1.1.0 — 2026-08-27 — home.mcp-connect.
 *   v1.0.0 — 2026-08-26 — Initial.
 */

/**
 * Id → () => Promise<Component>. Keep the keys sorted the way the registry declares them: common
 * first, then home, then portal, so a reader can hold the two files side by side.
 */
export const BLOCKS = {
  // ── Shared ──
  'common.freeform': () => import('/views/surface/freeform.js').then(m => m.FreeformBlock),

  // ── A member's home ──
  'home.nameplate': () => import('/views/surface/blocks-home.js').then(m => m.NameplateBlock),
  'home.waiting': () => import('/views/surface/blocks-home.js').then(m => m.WaitingBlock),
  'home.package-start': () => import('/views/home/package-start.js').then(m => m.PackageStartBlock),
  'home.mcp-connect': () => import('/views/surface/blocks-home.js').then(m => m.McpConnectBlock),
  'home.mat': () => import('/views/surface/blocks-home.js').then(m => m.MatBlock),
  'home.mailbox': () => import('/views/surface/blocks-home.js').then(m => m.MailboxBlock),
  'home.your-turn': () => import('/views/surface/blocks-home.js').then(m => m.YourTurnBlock),
  'home.ask': () => import('/views/surface/blocks-home.js').then(m => m.AskBlock),
  'home.teams': () => import('/views/surface/blocks-home.js').then(m => m.TeamsBlock),
  'home.chat-door': () => import('/views/surface/blocks-home.js').then(m => m.ChatDoorBlock),
  'home.fleet': () => import('/views/surface/blocks-home.js').then(m => m.FleetBlock),
  'home.agents': () => import('/views/surface/blocks-home.js').then(m => m.AgentsBlock),
  'home.overview': () => import('/views/surface/blocks-home.js').then(m => m.OverviewBlock),
  'home.things': () => import('/views/surface/blocks-home.js').then(m => m.ThingsBlock),
  'home.playbooks': () => import('/views/surface/blocks-home.js').then(m => m.PlaybooksBlock),
  'home.achievements': () => import('/views/surface/blocks-home.js').then(m => m.AchievementsBlock),
  'home.feed': () => import('/views/surface/blocks-home.js').then(m => m.FeedBlock),
  'home.open-items': () => import('/views/surface/blocks-home.js').then(m => m.OpenItemsBlock),
  'home.install-cta': () => import('/views/surface/blocks-home.js').then(m => m.InstallCtaBlock),
  'home.own-aimeat': () => import('/views/surface/blocks-home.js').then(m => m.OwnAimeatBlock),
  'home.trust': () => import('/views/surface/blocks-home.js').then(m => m.TrustBlock),
  'home.steps': () => import('/views/surface/blocks-home.js').then(m => m.StepsBlock),

  // ── The node's front page ──
  'portal.welcome-door': () => import('/views/surface/blocks-portal.js').then(m => m.WelcomeDoorBlock),
  'portal.pitch': () => import('/views/surface/blocks-portal.js').then(m => m.PitchBlock),
  'portal.wish': () => import('/views/surface/blocks-portal.js').then(m => m.WishBlock),
  'portal.build-invite': () => import('/views/surface/blocks-portal.js').then(m => m.BuildInviteBlock),
  'portal.connect-invite': () => import('/views/surface/blocks-portal.js').then(m => m.ConnectInviteBlock),
  'portal.changelog': () => import('/views/surface/blocks-portal.js').then(m => m.ChangelogBlock),
  'portal.gallery': () => import('/views/surface/blocks-portal.js').then(m => m.GalleryBlock),
  'portal.totals': () => import('/views/surface/blocks-portal.js').then(m => m.TotalsBlock),
  'portal.hero': () => import('/views/surface/blocks-portal.js').then(m => m.HeroBlock),
  'portal.agent-prompt': () => import('/views/surface/blocks-portal.js').then(m => m.AgentPromptBlock),
  'portal.ask-ai': () => import('/views/surface/blocks-portal.js').then(m => m.AskAiBlock),
  'portal.stats': () => import('/views/surface/blocks-portal.js').then(m => m.StatsBlock),
  'portal.transparency': () => import('/views/surface/blocks-portal.js').then(m => m.TransparencyBlock),
  'portal.text': () => import('/views/surface/blocks-portal.js').then(m => m.PortalTextBlock),
  'portal.board': () => import('/views/surface/blocks-portal.js').then(m => m.PortalBoardBlock),
  // The showroom (2026-08-28). Its sections live in views/landing-showroom*.js and are adapted in
  // blocks-portal.js like every other portal block.
  'portal.showroom-hero': () => import('/views/surface/blocks-portal.js').then(m => m.ShowroomHeroBlock),
  'portal.wall-intro': () => import('/views/surface/blocks-portal.js').then(m => m.WallIntroBlock),
  'portal.store': () => import('/views/surface/blocks-portal.js').then(m => m.StoreBlock),
  'portal.trust': () => import('/views/surface/blocks-portal.js').then(m => m.TrustBlock),
  'portal.rooms': () => import('/views/surface/blocks-portal.js').then(m => m.RoomsBlock),
  'portal.close': () => import('/views/surface/blocks-portal.js').then(m => m.CloseBlock),
  // The message frame's page (2026-09-14, TARGET-075). Its sections live in views/landing-v2*.js.
  'portal.frame-hero': () => import('/views/surface/blocks-portal.js').then(m => m.V2HeroBlock),
  'portal.frame-ten': () => import('/views/surface/blocks-portal.js').then(m => m.V2TenBlock),
  'portal.frame-projector': () => import('/views/surface/blocks-portal.js').then(m => m.V2ProjectorBlock),
  'portal.frame-signage': () => import('/views/surface/blocks-portal.js').then(m => m.V2SignageBlock),
  'portal.frame-cards': () => import('/views/surface/blocks-portal.js').then(m => m.V2CardsBlock),
  'portal.frame-wall': () => import('/views/surface/blocks-portal.js').then(m => m.V2WallBlock),
  'portal.frame-linux': () => import('/views/surface/blocks-portal.js').then(m => m.V2LinuxBlock),
  'portal.frame-close': () => import('/views/surface/blocks-portal.js').then(m => m.V2CloseBlock),
};

/**
 * The component for a block id, or null when this browser has none.
 *
 * `common.band` is deliberately absent: a band is not a component, it is the renderer's own grouping
 * of the blocks inside it, drawn by the renderer itself.
 */
export async function blockFor(id) {
  const load = BLOCKS[id];
  if (!load) return null;
  return (await load()) ?? null;
}
