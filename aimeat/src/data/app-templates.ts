/**
 * @file app-templates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Authoring-template registry — the "booster kit" data. Curated starting points
 *   the app-prompt builders (app-catalog + landing) inject so the AI copies from a model instead
 *   of building from scratch. Templates are DATA: adding one is a new entry here (+ its content),
 *   no code change. Served as JSON at GET /v1/app-templates and consumed by both prompt surfaces.
 *
 *   kinds (layered — see docs/internal/authoring-templates/):
 *     - app-shell  : a full app skeleton (boot + auth + layout + theme): the Atelier shells.
 *     - component  : a reusable block + its lib deps (future).
 *     - use-case   : composes an app-shell + components (+ optional package) (future).
 * @structure AppTemplate · getAppTemplates() · demonstratesOnlyDeprecated() · getAppTemplateIndex()
 * @version-history
 *   v2.3.0 - 2026-12-28 - shell-records: a whole app from its data model, where an app that keeps records starts.
 *   v2.2.2 - 2026-12-23 - The picker's five templates in Spanish, and approved Finnish wording.
 *   v2.2.1 — 2026-12-19 — comp-data-table names its pack, aimeat-ui-viewers, which is deprecated
 *     (the Atelier kit's table does the job): the index leaves the template out, and it stays
 *     readable by its id.
 *   v2.2.0 — 2026-12-11 — The index leaves out a template whose every pack is deprecated
 *     (demonstratesOnlyDeprecated): comp-three-scene (three r128) and comp-phaser-arcade (Phaser 3)
 *     are no longer offered to a new app and stay readable by their id. comp-p5-sketch is on p5 2
 *     (pack p5v2).
 *   v2.1.0 — 2026-12-01 — comp-paid-once: one thing sold once to a buyer with no account
 *     (aimeat-commerce products).
 *   v2.0.0 — 2026-11-19 — The Classic track is retired: shell-pure-client, shell-cortex and
 *     shell-extension (T1/T2/T3) are gone, and with them the `tier` field and the tier in the
 *     prompt menu line. The use cases and the workstation project are on the Atelier shell.
 *   v1.16.0 — 2026-09-19 — The index opens with the Atelier track (genres, then its shells), and
 *     shell-pure-client says it is the Classic track's shell. It said "the 80% case", which is a
 *     recommendation, and it stood first in a list whose genres came thirty rows later.
 *   v1.15.0 — 2026-09-02 — shell-phaser-game: the GAME shell on the Atelier track (Atelier app
 *     shell + the served aimeat-phaser base). Body in ./app-templates/game-shell.ts.
 *   v1.14.0 — 2026-08-29 — comp-leaflet-map: the real-map component template (leaflet pack).
 *   v1.13.0 — 2026-08-29 — kind `genre` + the thirteen approved genre scaffolds (bodies in
 *     ./app-templates/genres.ts) and the `track` field: genres are Atelier-only in the prompts.
 *   v1.0.0 — 2026-06-26 — initial registry + first app-shell (T1 pure-client).
 *   v1.1.0 — 2026-06-26 — app-shells T2 (cortex) + T3 (extension).
 *   v1.2.0 — 2026-06-26 — component library (auth-gated, private-store, shared-feed, ai-action, data-table, settings, dated-archive).
 *   v1.3.0 — 2026-06-26 — components: image-upload, realtime-room, search, list+detail (for marketplace / realtime-social / homepage use-cases).
 *   v1.4.0 — 2026-06-26 — use-case templates (full working scaffolds) + composes field; first: realtime-social.
 *   v1.5.0 — 2026-06-26 — use-case: marketplace (anon browse + search + detail + post with image); fix image-upload URL.
 *   v1.6.0 — 2026-06-26 — component: markdown (AIMEAT.md.render); use-case: homepage (personal site — profile + markdown blog + images + AI stories).
 *   v1.7.0 — 2026-06-26 — plain-language app-shell titles (drop T1/T2/T3 jargon): "Standard app",
 *     "Data app", "Connected app" — what a non-technical user gets, not the architecture.
 *   v1.8.0 — 2026-07-13 — template bodies extracted to ./app-templates/{shells,components,use-cases}.ts (max-file-lines).
 *   v1.9.0 — 2026-07-16 — packs?: string[] field (library-pack deps, Library Acceleration
 *     Program); components: mermaid-diagram + three-scene (demos for the mermaid/three packs).
 *   v1.10.0 — 2026-07-16 — component: public-intake (aimeat-intake) — the anonymous-submission path
 *     (lead/contact/feedback/RSVP/quiz forms) so AI app-builders discover the Public Intake capability.
 *   v1.12.0 — 2026-08-27 — shell-atelier (TARGET-074): the Atelier track's shell, deliberately
 *     tierless — Atelier is the other build track, not a rung on the T1–T3 ladder.
 *   v1.11.0 — 2026-08-25 — kind `project` + workstation-project: the layout around an app that
 *     outgrew one editable file. Every app in aimeat-apps that got there grew its own build script
 *     with its own set of guards; this hands over the guards. Not listed in the prompt's template
 *     menu — it applies to a minority of apps and the prompt is charged to every session.
 */

import { SHELL_ATELIER } from './app-templates/shells.js';
import { SHELL_RECORDS } from './app-templates/shell-records.js';
import { SHELL_PHASER_GAME } from './app-templates/game-shell.js';
import {
  COMP_AUTH_GATED,
  COMP_PRIVATE_STORE,
  COMP_SHARED_FEED,
  COMP_PUBLIC_INTAKE,
  COMP_AI_ACTION,
  COMP_DATA_TABLE,
  COMP_SETTINGS,
  COMP_DATED_ARCHIVE,
  COMP_IMAGE_UPLOAD,
  COMP_REALTIME_ROOM,
  COMP_SEARCH,
  COMP_LIST_DETAIL,
  COMP_MARKDOWN,
  COMP_MERMAID_DIAGRAM,
  COMP_THREE_SCENE,
  COMP_THREE_WORLD_SCENE,
  COMP_LEAFLET_MAP,
  COMP_P5_SKETCH,
  COMP_PIXI_STAGE,
  COMP_PHASER_ARCADE,
  COMP_FLOW_EDITOR,
  COMP_PAID_ONCE,
} from './app-templates/components.js';
import { USECASE_REALTIME_SOCIAL, USECASE_MARKETPLACE, USECASE_HOMEPAGE, USECASE_APP_IAM } from './app-templates/use-cases.js';
import { PROJECT_WORKSTATION } from './app-templates/workstation.js';
import { GENRE_BODIES, GENRE_INDEX } from './app-templates/genres.js';
import { getLibraryPack } from './library-packs.js';

export interface AppTemplate {
  /** Stable id, e.g. "shell-atelier". */
  id: string;
  /**
   * `project` is the odd one and deliberately so: it is not something the AI copies INTO an app,
   * it is the layout around an app that has outgrown one editable file — a build script, a publish
   * script and the guards. Kept out of the prompt's template menu (buildPromptTemplateSections)
   * because it applies to a minority of apps and the prompt is charged to every session.
   */
  /**
   * `genre` is a COMPLETE page in a committed register (the poster drop, the console, the
   * departure board, …) — the Atelier track's answer to "make it look like something": fork
   * one, swap the words and sources, keep the physics. Atelier-only in the prompts.
   */
  kind: 'app-shell' | 'component' | 'use-case' | 'project' | 'genre';
  /** The build track a template belongs to; absent means both. Genres are Atelier's. */
  track?: 'classic' | 'atelier';
  /**
   * Genres only, read from the page's own `aimeat-light` meta and never typed here: `fixed` keeps
   * its own colours whatever the person's light/dark and palette say, `follows` is drawn in the
   * theme's tokens and changes with them. It is the first thing an owner is asked to choose.
   */
  light?: 'fixed' | 'follows';
  title: string;
  /** One line shown in the picker and in the prompt index. */
  description: string;
  /** Client libs the template loads (for the AI's awareness). */
  libs: string[];
  /** Library-pack ids the template demonstrates/depends on (see src/data/library-packs.ts). */
  packs?: string[];
  /** For use-cases: the component/shell ids this scaffold builds on (for the index + matching). */
  composes?: string[];
  /** The model the AI copies from — a skeleton, not a finished app. */
  content: string;
}

const TEMPLATES: AppTemplate[] = [
  {
    // First of the shells: most apps keep records, and the page that is copied decides what is built.
    id: 'shell-records',
    kind: 'app-shell',
    track: 'atelier',
    title: 'Records app: a data model and one call',
    description: 'START HERE when a new app keeps records (tasks, projects, loans, bookings, customers, notes). A whole working app for a group\'s projects, made with Atelier 2: the data model in the head and one call, AIMEAT.atelier.modelApp(), which makes the sign-in, the projects with their own people, an overview of what waits and what has happened, a page for each kind with list, form, steps and board, the start text for an AI, the tour, and the tools of the person\'s AI. Replace the kinds with the owner\'s. Guide: GET /v1/prompts/build-app-atelier-2.',
    libs: ['aimeat-auth', 'aimeat-data', 'aimeat-live', 'aimeat-organism', 'aimeat-atelier-2'],
    packs: ['aimeat-atelier-2'],
    content: SHELL_RECORDS,
  },
  {
    // The ATELIER TRACK's shell (TARGET-074) — deliberately carries no tier: Atelier is the other
    // build track, not a capability rung on the Classic ladder. Its guide is its own prompt and
    // skill, and the description says so because this registry also feeds the shared picker.
    id: 'shell-atelier',
    kind: 'app-shell',
    title: 'Atelier app — the component-kit track (vivid by default)',
    description: 'The Atelier build track: an eight-line head, the served component kit (app shell, hero, lists, forms, tables, seven look presets) and structural mobile/accessibility guarantees. Guided by GET /v1/prompts/build-app-atelier and node:aimeat-app-builder-atelier — not by the standard build spec.',
    libs: ['aimeat-auth', 'aimeat-data', 'aimeat-atelier'],
    packs: ['aimeat-atelier'],
    content: SHELL_ATELIER,
  },
  {
    // The GAME shell, on the same track: the Atelier app shell with a Phaser 4 game inside it,
    // on the served aimeat-phaser base. `kind: 'app-shell'` is what puts it in the shells list
    // every picker and prompt menu reads (buildPromptTemplateSections filters on that kind);
    // `track: 'atelier'` is what says which guide built it.
    id: 'shell-phaser-game',
    kind: 'app-shell',
    track: 'atelier',
    title: 'Phaser game (Atelier shell + aimeat-phaser)',
    description: 'A whole small game to fork: the Atelier shell with the sign-in pill, a title screen with Play / Settings / Leaderboard, a playable level built from an ASCII map with keyboard, gamepad and touch controls, a HUD, coin and win sounds, a pause menu, one save record per player with the best per level, the settings page in a side panel, and the public board. Replace the map, the words and the look; the physics is already right.',
    libs: ['aimeat-auth', 'aimeat-data', 'aimeat-atelier', 'aimeat-phaser'],
    packs: ['phaser4'],
    content: SHELL_PHASER_GAME,
  },
  { id: 'comp-auth-gated', kind: 'component', title: 'Auth-gated section', description: 'Show/hide a section based on login state.', libs: ['aimeat-auth'], content: COMP_AUTH_GATED },
  { id: 'comp-private-store', kind: 'component', title: 'Private store', description: 'Save / list / remove a per-owner private collection.', libs: ['aimeat-data'], content: COMP_PRIVATE_STORE },
  { id: 'comp-shared-feed', kind: 'component', title: 'Shared feed', description: 'A public community feed — each user writes their own key, everyone reads.', libs: ['aimeat-data'], content: COMP_SHARED_FEED },
  { id: 'comp-public-intake', kind: 'component', title: 'Public form (anonymous submissions)', description: 'Let not-logged-in visitors submit a lead / contact / feedback / RSVP / quiz form into your workspace — the owner defines the form once, anyone submits with no account. The ONLY anonymous-write path.', libs: ['aimeat-intake'], content: COMP_PUBLIC_INTAKE },
  { id: 'comp-ai-action', kind: 'component', title: 'AI action button', description: "Run the user's own LLM on demand, render into an editable field.", libs: ['aimeat-auth', 'aimeat-ai'], content: COMP_AI_ACTION },
  { id: 'comp-data-table', kind: 'component', title: 'Data table', description: 'Sortable / filterable / paginated table via the viewers cortex.', libs: ['aimeat-ui-viewers'], packs: ['aimeat-ui-viewers'], content: COMP_DATA_TABLE },
  { id: 'comp-settings', kind: 'component', title: 'Settings panel', description: "Read / write the app's settings from memory.", libs: ['aimeat-data'], content: COMP_SETTINGS },
  { id: 'comp-dated-archive', kind: 'component', title: 'Dated archive', description: 'Group entries by date and render newest-first (news/journal).', libs: ['aimeat-data'], content: COMP_DATED_ARCHIVE },
  { id: 'comp-image-upload', kind: 'component', title: 'Image upload', description: 'Upload an image to storage and get a shareable public URL (marketplace listings, avatars).', libs: ['aimeat-auth', 'aimeat-storage'], content: COMP_IMAGE_UPLOAD },
  { id: 'comp-realtime-room', kind: 'component', title: 'Realtime room', description: 'Live presence + messages over a shared room — multiplayer games, chat, presence boards.', libs: ['aimeat-auth'], content: COMP_REALTIME_ROOM },
  { id: 'comp-search', kind: 'component', title: 'Search / filter', description: 'Instant client-side filter over a list, or server-side memory search.', libs: ['aimeat-data'], content: COMP_SEARCH },
  { id: 'comp-list-detail', kind: 'component', title: 'List + detail', description: 'Master/detail layout: a list, click an item to show its detail (directories, catalogs).', libs: [], content: COMP_LIST_DETAIL },
  { id: 'comp-markdown', kind: 'component', title: 'Markdown render', description: 'Render safe GFM markdown (AI stories, blog posts, docs) to styled HTML.', libs: ['aimeat-markdown'], content: COMP_MARKDOWN },
  { id: 'comp-mermaid-diagram', kind: 'component', title: 'Mermaid diagram', description: 'Render flowcharts / sequence / gantt / mindmap diagrams from text definitions (self-hosted mermaid pack), theme-aware, definitions saved to memory.', libs: [], packs: ['mermaid'], content: COMP_MERMAID_DIAGRAM },
  { id: 'comp-three-scene', kind: 'component', title: '3D scene (three.js)', description: 'A themed, resizable WebGL 3D scene on the self-hosted three.js pack (r128 UMD) — lights, camera, animation loop, theme-aware background.', libs: [], packs: ['three'], content: COMP_THREE_SCENE },
  { id: 'comp-three-world-scene', kind: 'component', title: '3D world scene (modern three + addons)', description: 'A modern three.js scene on the self-hosted three-world bundle (r185): OrbitControls, procedural Sky, ACES tone mapping, HDR skybox loading — the pack for beauty-first 3D worlds.', libs: [], packs: ['three-world'], content: COMP_THREE_WORLD_SCENE },
  { id: 'comp-leaflet-map', kind: 'component', title: 'Real map (Leaflet + OpenStreetMap)', description: 'An interactive map of the actual world on the self-hosted Leaflet pack and OpenStreetMap tiles: markers with popups, auto-fit bounds, the required attribution, and the two classic traps (container height, lat/lon order) already handled.', libs: [], packs: ['leaflet'], content: COMP_LEAFLET_MAP },
  { id: 'comp-p5-sketch', kind: 'component', title: 'p5.js sketch', description: 'An instance-mode p5.js 2 creative-coding sketch (generative art, particles) with an async setup, parameter persistence and image export via AIMEAT.', libs: [], packs: ['p5v2'], content: COMP_P5_SKETCH },
  { id: 'comp-pixi-stage', kind: 'component', title: 'PixiJS stage', description: 'A PixiJS v8 WebGL stage (async init, app.canvas, v8 Graphics chain) rendering hundreds of animated sprites.', libs: [], packs: ['pixi'], content: COMP_PIXI_STAGE },
  { id: 'comp-phaser-arcade', kind: 'component', title: 'Phaser arcade shell', description: 'A Phaser 3 game shell: generated textures (no asset files), FIT scaling, arcade physics, and an AIMEAT public high-score leaderboard.', libs: ['aimeat-auth', 'aimeat-data'], packs: ['phaser'], content: COMP_PHASER_ARCADE },
  { id: 'comp-flow-editor', kind: 'component', title: 'Flow / mindmap editor', description: 'An editable drag-and-drop flow or mindmap (aimeat-flow cortex): presets, connect, rename-on-dblclick, save/load to flow:* memory.', libs: ['aimeat-auth', 'aimeat-data'], packs: ['aimeat-flow'], content: COMP_FLOW_EDITOR },
  { id: 'comp-paid-once', kind: 'component', title: 'Sell one thing once (card payment, no account)', description: 'Sell a card, a level, a document or a pack once, to a buyer who needs no account: the owner declares the product, the buyer pays on Stripe\'s card page on the owner\'s own Stripe account and comes back to the same page, and the page asks the node whether the thing is paid. With the gift link, the test-sale note and the closed-sale state.', libs: ['aimeat-auth', 'aimeat-commerce'], content: COMP_PAID_ONCE },
  {
    id: 'usecase-realtime-social',
    kind: 'use-case',
    title: 'Realtime social room',
    description: 'A live room: logged-in users get live presence + chat with durable history. Chat, presence boards, multiplayer lobbies.',
    libs: ['aimeat-auth', 'aimeat-data'],
    composes: ['comp-realtime-room', 'comp-shared-feed', 'comp-auth-gated'],
    content: USECASE_REALTIME_SOCIAL,
  },
  {
    id: 'usecase-marketplace',
    kind: 'use-case',
    title: 'Marketplace (single-seller storefront)',
    description: 'Anyone browses + searches the public listings and opens a detail view; the seller posts listings with images. One public index key, anon-readable. For multi-seller, use an extension.',
    libs: ['aimeat-auth', 'aimeat-data', 'aimeat-storage'],
    composes: ['comp-list-detail', 'comp-image-upload', 'comp-search', 'comp-auth-gated'],
    content: USECASE_MARKETPLACE,
  },
  {
    id: 'usecase-homepage',
    kind: 'use-case',
    title: 'Homepage / personal site',
    description: 'A single-writer public site: anyone views the owner profile + blog/feed; the owner edits the profile and publishes posts (markdown body, images, optional AI-written draft).',
    libs: ['aimeat-auth', 'aimeat-data', 'aimeat-storage', 'aimeat-ai', 'aimeat-markdown'],
    composes: ['comp-markdown', 'comp-image-upload', 'comp-ai-action', 'comp-auth-gated'],
    content: USECASE_HOMEPAGE,
  },
  {
    id: 'usecase-app-iam',
    kind: 'use-case',
    title: 'Members and roles (own user community)',
    description: "An app with its OWN members. The NODE keeps who is a member — it tells them when they are approved or removed, keeps the list private, and moves their free access with their role — and the app keeps what a role may do. Ships the owner's roster panel and the applicant's request form.",
    libs: ['aimeat-auth', 'aimeat-iam', 'aimeat-data'],
    composes: ['comp-auth-gated'],
    content: USECASE_APP_IAM,
  },
  {
    id: 'workstation-project',
    kind: 'project',
    title: 'Big-app project layout (build it on your own machine)',
    description: 'For an app past roughly 300 kB: sources split into files, a build script that assembles the one HTML file the node serves (with the guards that catch what is otherwise invisible — a file left out of the order, two declarations of one name, a missing marker, a syntax error, a dist that drifted from src), presigned publish, and a size line printed on every build. Pairs with the skill node:aimeat-app-workstation.',
    libs: ['aimeat-auth', 'aimeat-data'],
    content: PROJECT_WORKSTATION,
  },
  // ── THE GENRES: complete committed registers, Atelier's answer to "make it look like
  //    something". Bodies live in ./app-templates/genres.ts (generated from the approved
  //    probes); fork one, swap the words and sources, keep the physics.
  ...GENRE_INDEX.map(({ id, title, description }): AppTemplate => ({
    id: `genre-${id}`,
    kind: 'genre',
    track: 'atelier',
    title,
    description,
    libs: ['aimeat-atelier'],
    content: GENRE_BODIES[id]!,
  })),
];

// Localized title/description for the picker (the templates a non-technical user
// actually sees). English lives on the template itself; other languages overlay
// here, keyed by id. Only the picker-visible templates (shells + use-cases) need it.
const TRANSLATIONS: Record<string, Record<string, { title: string; description?: string }>> = {
  fi: {
    'shell-records': { title: 'Tietoja säilyttävä sovellus', description: 'Kokonainen toimiva sovellus kopioitavaksi: kirjautuminen, ryhmän projektit, yleiskuva siitä mikä odottaa ja mitä on tapahtunut, sivu jokaiselle asialle (lista, lomake, vaiheet ja taulu), ihmiset, tekoälyn aloitusohje ja työkalut omalle tekoälylle. Vaihda asiat omiksesi.' },
    'shell-atelier': { title: 'Atelier-sovellus (valmiit käyttöliittymän osat)', description: 'Atelier-sovelluksen pohja: kahdeksan rivin head-osa, palvelimelta tulevat käyttöliittymän osat (sovelluksen kehys, otsikkokuva, luettelot, lomakkeet, taulukot, seitsemän valmista ulkoasua) sekä rakenne, joka varmistaa mobiilikäytön ja saavutettavuuden. Ohjeet: GET /v1/prompts/build-app-atelier ja node:aimeat-app-builder-atelier, ei tavallinen rakennusohje.' },
    'shell-phaser-game': { title: 'Phaser-peli (Atelier-kuori + aimeat-phaser)', description: 'Valmis pieni peli kopioitavaksi: Atelier-kuori ja kirjautuminen, alkuruutu (Pelaa / Asetukset / Tulostaulu), pelattava kenttä ASCII-kartasta, ohjaus näppäimistöltä, ohjaimelta ja kosketusnäytöltä, HUD, kolikko- ja voittoäänet, taukovalikko, yksi tallennustietue pelaajaa kohden ja kenttäkohtaiset ennätykset, asetukset sivupaneelissa sekä julkinen tulostaulu. Vaihda kartta, sanat ja ulkoasu, fysiikka on jo kunnossa.' },
    'usecase-realtime-social': { title: 'Reaaliaikainen yhteisöhuone', description: 'Kirjautuneet käyttäjät näkevät, ketkä ovat paikalla, ja keskustelevat. Keskusteluhistoria säilyy. Sopii keskusteluihin, läsnäolotauluihin ja moninpelien odotushuoneisiin.' },
    'usecase-marketplace': { title: 'Kauppapaikka (yhden myyjän myymälä)', description: 'Kuka tahansa voi selata ja hakea julkisia ilmoituksia ja avata niiden tiedot. Myyjä lisää ilmoituksia kuvineen.' },
    'usecase-homepage': { title: 'Kotisivu / henkilökohtainen sivusto', description: 'Yhden kirjoittajan julkinen sivusto. Kuka tahansa voi lukea profiilin ja blogin; omistaja muokkaa ja julkaisee.' },
  },
  es: {
    'shell-records': { title: 'Aplicación que guarda registros', description: 'Una aplicación completa para copiar: inicio de sesión, los proyectos del grupo, un resumen de lo que espera y lo que ha pasado, una página para cada cosa (lista, formulario, pasos y tablero), las personas, el texto de inicio para una IA y las herramientas para tu propia IA. Cambia las cosas por las tuyas.' },
    'shell-atelier': { title: 'Aplicación Atelier (con los componentes de interfaz listos)', description: 'Plantilla de una aplicación Atelier: un head de ocho líneas, los componentes de interfaz que sirve el servidor (marco de la aplicación, imagen de portada, listas, formularios, tablas, siete estilos listos) y una estructura que asegura el uso en el celular y la accesibilidad. Guías: GET /v1/prompts/build-app-atelier y node:aimeat-app-builder-atelier, no la guía de construcción normal.' },
    'shell-phaser-game': { title: 'Juego con Phaser (marco Atelier + aimeat-phaser)', description: 'Un juego pequeño y completo para copiar: marco Atelier e inicio de sesión, pantalla inicial (Jugar / Ajustes / Tabla de puntos), un nivel que se juega y sale de un mapa ASCII, control con teclado, mando y pantalla táctil, marcador en pantalla, sonidos de moneda y de victoria, menú de pausa, un registro de partida por jugador y récords por nivel, ajustes en el panel lateral y una tabla de puntos pública. Cambia el mapa, los textos y el estilo; la física ya está lista.' },
    'usecase-realtime-social': { title: 'Sala social en tiempo real', description: 'Quienes inician sesión ven quién está presente y conversan. El historial de la conversación se conserva. Sirve para chats, tableros de presencia y salas de espera de juegos multijugador.' },
    'usecase-marketplace': { title: 'Tienda (un solo vendedor)', description: 'Cualquiera puede recorrer y buscar los anuncios públicos y abrir sus detalles. Quien vende agrega anuncios con imágenes.' },
    'usecase-homepage': { title: 'Página personal', description: 'Sitio público de una sola persona que escribe. Cualquiera puede leer el perfil y el blog; quien es su propietario edita y publica.' },
  },
};

/** All authoring templates. */
export function getAppTemplates(): AppTemplate[] {
  return TEMPLATES;
}

/**
 * Lightweight index (no content) — for injecting a menu into a prompt or rendering
 * a picker. Pass a `lang` (e.g. 'fi') to get localized title/description where a
 * translation exists; everything else falls back to the canonical English.
 */
/** What a genre page says about its own light. A page that says nothing keeps its own colours. */
export function genreLight(content: string): 'fixed' | 'follows' {
  return /<meta\b[^>]*name\s*=\s*["']aimeat-light["'][^>]*content\s*=\s*["']follows["']/i.test(content.slice(0, 4096)) ? 'follows' : 'fixed';
}

/**
 * Whether every library pack a template demonstrates is deprecated. Such a template is the demo of
 * a file the node keeps only for the apps that already name it, so the index does not offer it to a
 * new app; it is still served by its id for whoever has the id.
 */
export function demonstratesOnlyDeprecated(t: AppTemplate): boolean {
  return !!t.packs && t.packs.length > 0 && t.packs.every(id => getLibraryPack(id)?.status === 'deprecated');
}

export function getAppTemplateIndex(lang?: string): Array<Pick<AppTemplate, 'id' | 'kind' | 'track' | 'title' | 'description' | 'libs' | 'light'>> {
  const tr = (lang && TRANSLATIONS[lang]) || null;
  // The Atelier track first: the genres, then its two shells, then everything else in registry
  // order. A list is read from the top, and until 2026-09-19 this one opened with the Classic
  // shell and ended, thirty rows later, with the genres a build is meant to start from.
  const rank = (t: AppTemplate): number => (t.kind === 'genre' ? 0 : t.id === 'shell-atelier' || t.track === 'atelier' ? 1 : 2);
  const ordered = TEMPLATES.filter(t => !demonstratesOnlyDeprecated(t))
    .map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i).map(x => x.t);
  return ordered.map(({ id, kind, track, title, description, libs, content }) => {
    const o = tr && tr[id];
    return { id, kind, track, title: (o && o.title) || title, description: (o && o.description) || description, libs, ...(kind === 'genre' ? { light: genreLight(content) } : {}) };
  });
}

/**
 * A prompt section listing the ready-made app templates (shells → components → use-cases)
 * so a generator prompt can tell the AI "start from one of these, fetch its content, compose".
 * Generated from the registry (drift-proof), mirroring buildPromptLibrarySections().
 * Pass `nodeUrl` (no trailing slash) so the fetch pointer is correct; `lang` localizes titles.
 */
export function buildPromptTemplateSections(nodeUrl: string, lang?: string): string {
  const idx = getAppTemplateIndex(lang);
  const byKind = (k: AppTemplate['kind']) => idx.filter(t => t.kind === k);
  const line = (t: { id: string; title: string; description: string; libs?: string[] }) => {
    const libs = (t.libs && t.libs.length) ? ` — libs: ${t.libs.join(', ')}` : '';
    return `- ${t.id} — ${t.title}: ${t.description}${libs}`;
  };
  let s = '### Ready-made templates (compose from these — do NOT start from a blank file)\n';
  s += 'Fetch any template\'s full content with GET ' + nodeUrl + '/v1/app-templates/<id>; the index is GET ' + nodeUrl + '/v1/app-templates.\n\n';
  const shells = byKind('app-shell');
  if (shells.length) s += 'App shells (pick ONE as the base):\n' + shells.map(line).join('\n') + '\n\n';
  const comps = byKind('component');
  if (comps.length) s += 'Components (drop into a shell as needed):\n' + comps.map(line).join('\n') + '\n\n';
  const uses = byKind('use-case');
  if (uses.length) s += 'Full use-case examples (whole small apps to adapt):\n' + uses.map(line).join('\n') + '\n\n';
  return s;
}
