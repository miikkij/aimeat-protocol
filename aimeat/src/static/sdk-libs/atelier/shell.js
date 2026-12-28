/**
 * @file atelier/shell.js
 * @description The Atelier app shell and its navigation pieces. `app(spec)` is the one call that
 *   eats the ceremony every app used to copy: the stylesheet, the top bar with the login-pill
 *   mount, the single scrolling main region with the bottom chrome strip reserved, the designed
 *   loading/empty/error/sign-in states, the login boot (mount + poll, because the app-origin
 *   silent login resolves async and may never call onLogin), and the language re-render hook.
 *
 *   THE SHELL RENDERS AND WIRES; IT DOES NOT FETCH. The auth library is used only when the host
 *   page loaded it (feature-detected on window.AIMEAT.auth) — the shell itself makes no network
 *   call and holds no credentials. An app that skips aimeat-auth still gets the frame and the
 *   states; it just boots with a null session when `requireLogin` is off.
 *
 *   MOBILE SAFETY IS STRUCTURAL. The main region is the only scroller, the page never scrolls
 *   horizontally, fixed bottom UI and the scroller both reserve var(--aimeat-chrome-bottom), and
 *   every interactive element the shell renders meets the touch minimum — all of it in the
 *   stylesheet, none of it the app's to remember.
 *
 *   THE BAR IS WHERE THE KIT MEETS THE TWO PRESENTATION DECISIONS. Light/dark belongs to the
 *   account pill (aimeat-auth's mode switch travels with it), so the shell does not draw that
 *   control: it catches its click on the way down and lets the new theme open from the button
 *   as an iris. Motion is the shell's own switch, beside it. Both write on the root element, so
 *   both reach every component without one of them being told.
 * @structure app(spec) → { el, main, set, status, t, i18n, destroy }; section, tabs and bottomNav
 *   live in shell-parts.js and are exported from here too
 * @usage  const a = AIMEAT.atelier.app({ title: 'Errands', onReady(session) { render(a); } });
 *         a.main.appendChild(view);   // the main element is yours to fill
 * @version-history
 *   v0.86.0 — 2026-12-28 — `title`, `motto` and `signInWhy` may also be one text per language, `{ en, fi }`.
 *   v0.85.0 — 2026-12-27 — `navStyle: 'cards'`, `introduction`, `news` and `helpMenu` (shell-help.js), with one Help
 *     button in the bar. The logo and the phone's bar moved to shell-nav.js, to keep this file under 800 lines.
 *     The bar has the app's own colour, `mark`, `pattern` and `tagline` (shell-brand.js), for every app.
 *   v0.78.0 — 2026-12-23 — The app's name is the page's level-1 heading while the page has no h1 (app-heading.js).
 *   v0.77.0 — 2026-12-21 — The sign-in card has its own button: Sign in (or Review and allow, for a
 *     new permission), which opens the node's window with AIMEAT.auth.signIn(). `signInWhy` gives the
 *     app's reason for the account in place of the general sentence. The card no longer sends the
 *     person to the account button in the corner.
 *   v0.75.0 — 2026-12-19 — `title`, `tagline` and `footer` take a function as well as words, read
 *     again on every language change. An app in two languages had the bar's title stay in the
 *     first one: the shell re-set the same string, and nothing said to call set({ title }).
 *   v0.72.0 — 2026-12-12 — An app that was updated and asks for a new permission (AIMEAT.auth
 *     pendingConsent(), the 'consent-needed' event) shows its card at once, saying the app asks for a
 *     new permission and where to allow it, not "Sign in to continue": the person is signed in.
 *   v0.71.0 — 2026-11-21 — An app made with nav: 'side' and no entries gets a nav whose first
 *     set({ items }) builds the side column and the phone bar; it was null, so the column could
 *     never appear (appdev pitfall atelier/atelier-kit-migration-traps, part 1). Every other app's
 *     nav is as before.
 *   v0.69.0 — 2026-11-10 — Two optional hooks. onSession(session): with requireLogin off the app
 *     starts once, and a session that appears after onReady ran (a restore that finished late, a
 *     sign-in) never reached it; it does now. onOffline(who): the node gives no answer and the
 *     sign-in library names the person who signed in on this browser last, so an app that keeps a
 *     copy on the device opens it; the sign-in card leaves, and the session that arrives when the
 *     network returns still goes to onReady. An app that gives neither behaves as before.
 *   v0.68.1 — 2026-11-02 — A phone reaches every page of a side-navigation app (Jouni, Kehitysputki
 *     on a phone: no menu at all, because every entry had a group and the bar was empty). The bar
 *     ends in a Menu entry that opens every page in a sheet, grouped as the column groups them,
 *     whenever the bar leaves an entry out; a bar the app gave nothing gets the first three
 *     entries. An app that carries its own `more` entry in the bar keeps it, and gets no second.
 *   v0.72.0 — 2026-11-22 — `tour` takes a tour (tour.js); without one, a page that declares
 *     `#aimeat-tour` gets one made here. Its button stands in the bar before the guide's, and its
 *     invitation comes once, after the first onReady (`tour: false` for neither). The handle's
 *     `tour` is that tour, or null.
 *   v0.68.0 — 2026-10-03 — `help` takes a handbook (handbook.js): its button stands in the bar.
 *   v0.67.0 — 2026-10-01 — The tab row scrolls ITSELF so the chosen tab is fully in view: at the
 *     first draw, on a pick and on set({ value }), smoothly on a change unless motion is reduced
 *     (scroll-edge.js keepInView). Only the strip's scrollLeft moves, never the page. The bar's
 *     less-motion helpers moved to shell-motion.js unchanged, to keep this file under 800 lines.
 *   v0.66.0 — 2026-09-29 — `logo` takes a small inline image (data:image, at most 8192 characters):
 *     a package carries the app's file and not the owner's storage, so a mark read from storage was
 *     missing on every customer node. A larger data: URI, or one that is not an image, is refused.
 *   v0.65.0 — 2026-09-29 — `margins` puts one of the node's margin figures on at start (margins.js).
 *   v0.64.0 — 2026-09-28 — The tab row's chosen fill is the ink (ink.js): one marker that travels
 *     to the next tab on two edge springs, kept live through the view transition.
 *   v0.63.0 — 2026-09-28 — THE WORKBENCH FRAME: `logo` draws the app's own mark before the title
 *     (the brand cluster; the login pill and its mount are untouched), and `nav: 'side'` puts the
 *     pages in a left column (workbench.js sideNav) beside a capped content column, both inside
 *     one scrolling frame, with the phone's bottom bar carrying the top-level pages. The handle
 *     carries `nav.set({ value, items })` so counts and the mark follow the app.
 *   2026-09-09 - Public apps stay open when auth discards a stale session or logs out.
 *   v0.51.0 — 2026-09-05 — THE SECTION AND THE TWO NAVIGATIONS TAKE WHAT THE APP GIVES THEM:
 *     `parts.actions` puts the app's own right-hand side beside the section's title (and only
 *     then does the head become a row, so a section nobody customised keeps the markup it had),
 *     `parts.before` / `parts.after` sit either side of the body, `parts.tab` and `parts.item`
 *     take a node where a navigation entry only ever took a string, every element carries
 *     `data-ak-part`, and the three take variants (dense, plain, quiet, pill) and two tokens.
 *   v0.47.0 — 2026-09-05 — THE AMBIENT behind the frame (wish-atelier-ambient-visuals): app()
 *     mounts the one layer allowed to move at idle, the look deciding unless `ambient` names a
 *     preset (a string, or { preset, alpha, speed, fps, gl }) and `ambient: false` opting out;
 *     set({ ambient }) changes it later. The WEATHER switch (Off, Calm, Full) stands before the
 *     motion switch while a preset is in force and hides when the look runs none. The handle
 *     carries both as `ambient` and `weather`.
 *   v0.46.0 — 2026-09-02 — The bar carries the kit's transitions: the theme flip opens as an
 *     IRIS from the mode button's own centre (the click is caught in the bar's capture phase and
 *     replayed inside the transition, because the control flips the root the moment it is let
 *     through), set({ look }) changes the look behind a CURTAIN unless the call says
 *     `quiet: true`, and a LESS-MOTION switch stands beside the account pill.
 *   v0.4.0 — 2026-08-28 — The boot gate presents the APP: while login resolves, the status card
 *     is the whole page (centered, main hidden — .ak-app--gate), and the sign-in card carries the
 *     app's own name and its `tagline` before the how-to. The second AEB review met a bare system
 *     sentence floating over 700px of nothing; a first visit is a designed screen now.
 *   v0.3.0 — 2026-08-28 — set({ density }): the comfortable/compact preference as one class over
 *     the tokens (TARGET-074 phase 7). The touch minimum never shrinks with it.
 *   v0.2.0 — 2026-08-28 — The signed-out grace: with requireLogin on and no session, the shell used
 *     to show "Loading…" forever — the first AEB review's worst Atelier finding. Now the loading
 *     state yields to the designed sign-in state after a short grace, and the sign-in state carries
 *     a default hint pointing at the account pill.
 *   v0.1.0 — 2026-08-27 — Initial (TARGET-074 phase 1, slice 1).
 */
import { el, clear, resolve, uid, injectStyle, enter, setMotion, setMotionDefaults } from './dom.js';
import { appHeading } from './app-heading.js';
import { t, i18n } from './i18n.js';
import { emptyState } from './state.js';
import { screenTransition, curtain } from './transitions.js';
import { ambient } from './ambient.js';
import { weather } from './ambient-parts.js';
import { sideNav } from './workbench.js';
import { sheet } from './dialog.js';
import { section, tabs, bottomNav } from './shell-parts.js';

export { section, tabs, bottomNav };
import { margins } from './margins.js';
import { motionLabel, motionIcon, motionIsLess } from './shell-motion.js';
import { shellHelp } from './shell-help.js';
import { phoneBar, MENU_ID } from './shell-nav.js';
import { shellBrand } from './shell-brand.js';
import { frameOf, stageFrame } from './shell-frames.js';

/** How often the boot poll looks for a session the silent login produced without an event. */
const BOOT_POLL_MS = 300;

/** How long the boot may say "loading" before a signed-out visitor gets the designed sign-in
 * state instead. Long enough for the app-origin silent login to resolve, short enough that a
 * signed-out first visit never reads as a hung page. */
const SIGNIN_GRACE_MS = 2500;

/** The account pill's own light/dark control, which the shell wraps in an iris. */
const MODE_BUTTON = '#aimeat-mode-switch button[data-mode]';

/**
 * @typedef {object} AppHandle
 * @property {HTMLElement} el
 * @property {HTMLElement} main  the main region; with `frame: 'stage'`, the stage's surface
 * @property {HTMLElement|null} controls  the stage's controls panel to fill; null without `frame: 'stage'` and `controls`
 * @property {{ setOpen: (on: boolean) => void, setTitle: (text: string) => void }|null} stage  the stage's panel, to fold or name; null without a stage
 * @property {(patch: { title?: string|(() => string), look?: string, density?: 'comfortable'|'compact',
 *   quiet?: boolean, ambient?: AmbientWish }) => void} set
 * @property {(kind: 'loading'|'ready'|'empty'|'error'|'signin'|'none', opts?: { title?: string, hint?: string, onRetry?: () => void }) => void} status
 * @property {(key: string, vars?: Record<string, any>) => string} t
 * @property {typeof i18n} i18n
 * @property {{ set: (patch: { value?: string, items?: any[] }) => void }|null} nav  the navigation, when navItems were given or nav is 'side'
 * @property {import('./ambient.js').AmbientHandle|null} ambient  the layer behind the frame (null after `ambient: false`)
 * @property {{ el: HTMLElement }|null} weather  the bar's weather switch
 * @property {AppTourHandle|null} tour  the app's tour (tour.js), handed over or made from #aimeat-tour
 * @property {{ open: () => void, close: () => void }|null} introduction  the app's introduction (introduction.js)
 * @property {{ open: () => void, close: () => void, news: () => void, feedback: () => void, set: (patch: any) => void }|null} helpMenu  the bar's one Help button
 * @property {() => void} destroy
 */

/**
 * What the shell needs of a tour: its header button, its invitation and its end.
 * @typedef {{ button: () => HTMLElement|null, invite: () => boolean, destroy?: () => void }} AppTourHandle
 */

/**
 * What an app may say about its ambient: a preset id or 'none', false for no layer at all,
 * null or undefined for "the look decides", or the full wish.
 * @typedef {string|false|null|undefined|{ preset?: string|null, alpha?: number, speed?: number,
 *   fps?: number, gl?: boolean, post?: any }} AmbientWish
 */

/**
 * The layer's spec from an app's wish. A string names the preset; an object carries the
 * numbers and the post chain (effects run over the layer's own field); anything else hands
 * the decision to the look.
 * @param {AmbientWish} want
 */
function ambientSpec(want) {
  if (typeof want === 'string') return { preset: want };
  if (want && typeof want === 'object') {
    return {
      preset: want.preset == null ? null : want.preset,
      alpha: want.alpha, speed: want.speed, fps: want.fps, gl: want.gl, post: want.post,
    };
  }
  return { preset: null };
}

/**
 * The app shell.
 * @param {{
 *   target?: string|Element, title: string|(() => string), tagline?: string|(() => string), motto?: string|(() => string),
 *   look?: string, footer?: string|(() => string),
 *   logo?: string, mark?: string|Node, pattern?: string, bar?: 'colour'|'plain', help?: { button: () => HTMLElement },
 *   tour?: false | AppTourHandle, introduction?: any, news?: any, helpMenu?: boolean|object,
 *   navItems?: Array<{ id: string, label: string, count?: number|string, tone?: string,
 *     group?: string, bottom?: boolean, onPick?: (item: any) => void }>,
 *   nav?: 'bottom'|'side', navStyle?: 'cards', navValue?: string, navLabel?: string,
 *   frame?: 'pages'|'stage'|'reading', controls?: boolean|{ title?: string, open?: boolean },
 *   requireLogin?: boolean, signInWhy?: string|(() => string),
 *   ambient?: AmbientWish, motion?: boolean, margins?: string|false,
 *   onReady?: (session: any) => void, onLogout?: () => void,
 *   onSession?: (session: any) => void, onOffline?: (who: { owner: string, ghii: string, displayName: string, at: string }) => void,
 * }} spec
 *   `signInWhy` is one sentence on why the app needs an account ("Your lists are kept in your own
 *   account."), shown on the sign-in card in place of the general "Sign in to continue."; the card
 *   has its own Sign in button, which opens the node's sign-in window (AIMEAT.auth.signIn()).
 *   `title`, `tagline` and `footer` are words, or a function that returns the words in the
 *   language of the moment: `title: () => a.t('app.title')` (or AIMEAT.atelier.i18n.t). The
 *   function form is read again on every language change, so the bar and the footer follow the
 *   language switch with no listener in the app; plain words stay as they were given until
 *   `set({ title })`.
 *   `navStyle: 'cards'` draws the side column's groups as cards, each heading in its own colour and each
 *   entry with its `icon` (nav-icons.js names, or path data); the phone's Menu shows the same cards.
 *   `introduction` ({ title, lead, audiences, … }, introduction.js) says what the app is and who it is
 *   for: on the sign-in card, on a card at the first visit, and in the help menu. `news` is the list of
 *   changes ({ date, title, text }, newest first). Either of them, or `helpMenu: true`, gives the bar ONE
 *   Help button that gathers the introduction, the tour, the guide (`help`), the news and feedback to
 *   the author; without them the tour and the guide keep their own buttons.
 *   `margins` puts one of the node's margin figures ('a'..'h', margins.js) on the empty sides of a
 *   wide frame; the person's own home choice is the app's to read and hand to margins().
 *   `logo` is the app's own square mark (an https or storage URL, or a data:image of at most 8192
 *   characters, the one form a package carries to a customer node), drawn before the title in the
 *   place of `mark`.
 *   THE BAR has the app's own colour, a tile with its mark, the name with its last word emphasised, the
 *   `motto` under it, and a pattern (shell-brand.js). `motto` is a few words, 'From wish to production';
 *   without it the `tagline` stands there when it is at most 48 characters. `mark` is what
 *   the app is about: 'pipeline', 'chart', 'calendar', 'home', 'list', 'people', 'money', 'chat', 'book',
 *   'map', 'box', 'mail', 'health', 'music', 'image', 'game', 'food', 'tools', 'nature' or 'shield' (brand-art.js),
 *   which gives the pattern too; or a nav-icons.js name, path data on a 24 grid, or a node. `pattern` names
 *   another one ('waves', 'rings', 'steps', 'none'). Without them the tile has the name's first letter.
 *   An app whose own styles or elements changed the bar keeps the plain bar; `bar: 'colour'` or `'plain'`
 *   decides it. `nav: 'side'` puts `navItems` in a left column beside a capped content
 *   column (the workbench layout); an entry may carry a `count`, a `tone` dot and a `group`
 *   heading, and on a phone the column becomes the bottom bar with the ungrouped entries (or
 *   those marked `bottom: true`), ending in a Menu that opens every entry in a sheet.
 *   `frame: 'stage'` makes one working surface the whole page under the bar (the handle's `main`
 *   is that surface) and, with `controls`, gives one panel for the app's controls (the handle's
 *   `controls`): a float at the top right of a wide window, a sheet at the bottom edge of a
 *   phone. `frame: 'reading'` holds the main column to a reading measure. Both are shell-frames.js;
 *   with `nav: 'side'` the option is not read, because that frame already caps its column.
 *   `motion: false` is the WHOLE opt-out from the kit's default motion for this app: no
 *   entrances, no enter/exit/move on a change, no count-up, no transition between views.
 *   Everything still renders and still works; nothing travels. It is one option because the
 *   alternative — an app remembering to switch off each move — is how a screen ends up half
 *   still. A single block opts out on its own with `motion: false` in its props, and the
 *   viewer's Less-motion switch and the operating system's reduced motion always win over both.
 * @returns {AppHandle}
 */
export function app(spec) {
  injectStyle();
  if (spec.margins !== undefined) margins(spec.margins);

  const state = { title: spec.title, look: spec.look || 'vivid' };
  const titleId = uid('ak-app-title');
  /**
   * A text the app gave as words, or as a function that returns the words in the language of the
   * moment. The function form is read again on every language change, so the bar, the footer and
   * the sign-in card follow the language switch without the app listening for it.
   * @param {string|(() => string)|null|undefined} value
   * @returns {string}
   */
  function words(value) {
    const texts = /** @type {any} */ (value);
    if (texts && typeof texts === 'object') return String(texts[i18n.lang()] || texts.en || Object.values(texts)[0] || '');
    if (typeof value !== 'function') return value == null ? '' : String(value);
    try {
      const said = value();
      return said == null ? '' : String(said);
    } catch (err) {
      console.debug('aimeat-atelier: a text function of the app shell threw', err);
      return '';
    }
  }

  const heading = el('span', { class: 'ak-app__title', id: titleId });
  const stopHeading = appHeading(heading);
  const pill = el('span', { class: 'ak-app__pill', id: 'login' });

  // The LESS-MOTION switch, beside the account pill's own theme control: one small button, its
  // state in aria-pressed, its words in the title. Everything downstream already asks
  // reducedMotion(), so this one click quiets the whole kit.
  const motionBtn = el('button', {
    type: 'button',
    class: 'ak-app__motion',
    'data-ak-noguard': true,
    'aria-pressed': motionIsLess() ? 'true' : 'false',
    title: motionLabel(),
    'aria-label': motionLabel(),
    on: {
      click: function () { setMotion(motionIsLess() ? 'auto' : 'less'); },
    },
  }, motionIcon());
  // The switch follows the choice rather than owning it: a second control, or the app's own
  // call to setMotion, moves this one too.
  const syncMotion = function () {
    motionBtn.setAttribute('aria-pressed', motionIsLess() ? 'true' : 'false');
  };
  window.addEventListener('ak-motion', syncMotion);

  // The mark, the name and the words under it travel together, and the pattern takes the ground that is
  // free after them (shell-brand.js). The pill is not part of this and is not moved.
  const brand = shellBrand(spec, heading);
  const nameTheApp = function () { brand.paint(words(state.title), words(spec.motto != null ? spec.motto : spec.tagline)); };
  nameTheApp();
  let booted = false;
  // What explains the app (shell-help.js): one Help button, or the tour's and the guide's own.
  const help = shellHelp(spec, { booted: function () { return booted; }, signIn: openSignIn, root: function () { return root; } });
  const bar = el('header', { class: 'ak-app__bar' }, [brand.el, brand.art, ...help.buttons, motionBtn, pill]);
  brand.join(bar);

  // THE THEME OPENS AS AN IRIS. The light/dark control is not the shell's: it travels inside
  // the account pill and flips <html data-theme> the instant it is clicked, which is one frame
  // too early for anything to photograph the old screen. So the click is caught here on the way
  // DOWN, held, and replayed inside a screen transition opening from the button's own centre:
  // the control still does the flip, in its own code, one beat later. Under reduced motion
  // screenTransition just runs, and the replay is the plain flip it always was.
  let replaying = false;
  const onBarClick = function (ev) {
    if (replaying) return;
    const start = /** @type {Element|null} */ (ev.target);
    if (!start || typeof start.closest !== 'function') return;
    const btn = /** @type {HTMLElement|null} */ (start.closest(MODE_BUTTON));
    if (!btn || !bar.contains(btn) || btn.getAttribute('aria-pressed') === 'true') return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    // The kit's double-click guard has nothing to protect on an instant toggle, and it would
    // read the replay as the repeat it swallows. This is the guard's own opt-out, set on the
    // control the first time it is used.
    btn.setAttribute('data-ak-noguard', '');
    const box = btn.getBoundingClientRect();
    screenTransition('iris', function () {
      replaying = true;
      try { btn.click(); } finally { replaying = false; }
    }, { from: { x: box.left + box.width / 2, y: box.top + box.height / 2 } });
  };
  bar.addEventListener('click', onBarClick, true);

  const statusHost = el('div', { class: 'ak-app__status' });
  // THE SIDE NAVIGATION MODE (`nav: 'side'`): the pages stand in a column left of a capped
  // content column, and the two scroll together inside one frame, so the column stays in place
  // while the page moves. On a phone the column gives way to the bottom bar (the stylesheet
  // decides by width), carrying the top-level pages and a Menu with all of them.
  // `let`: an app made with nav: 'side' and no entries yet gets the column on its first
  // nav.set({ items }) (enterSideMode below).
  let sideMode = spec.nav === 'side' && !!(spec.navItems && spec.navItems.length);
  const main = el('main', { class: 'ak-app__main' + (sideMode ? '' : ' ak-scroll') });
  let sideHost = sideMode ? el('aside', { class: 'ak-app__side' }) : null;
  const frame = sideMode ? el('div', { class: 'ak-app__frame ak-scroll' }, [sideHost, main]) : null;
  // THE FRAME (`frame`): a stage or a reading column (shell-frames.js). The side-navigation frame
  // is its own answer, so an app that asked for it gets no second one.
  const framed = spec.nav === 'side' ? null : frameOf(spec.frame);
  const stage = framed === 'stage' ? stageFrame(main, spec.controls) : null;
  const footer = spec.footer != null
    ? el('footer', { class: 'ak-app__foot', text: words(spec.footer) })
    : null;

  const root = el('div', {
    class: 'ak-root ak-app' + (sideMode ? ' ak-app--sidenav' : '') + (spec.navStyle === 'cards' ? ' ak-app--navcards' : '') + (framed ? ' ak-app--' + framed : ''),
    'data-ak-look': state.look,
    'data-ak-frame': framed,
    'aria-labelledby': titleId,
  }, [bar, statusHost, frame || main, footer]);

  // The app's own answer about motion, stamped on the frame rather than kept in a closure: every
  // part built inside it — now or later, by the app or by the mosaic — reads the same mark, and
  // so does the stylesheet.
  if (spec.motion === false) setMotionDefaults(root, false);

  let nav = null;
  let side = null;
  // In side mode the bar carries a subset, so the shell remembers the whole list and the open
  // page: the Menu sheet lists all of it, and the bar marks Menu while the page is not in the bar.
  let allItems = [];
  let barItems = [];
  let current = '';
  let menuSheet = null;
  /** The entries as the app gave them, each pick also moving the other navigation's mark. */
  function linked(items) {
    return items.map(function (it) {
      return Object.assign({}, it, {
        onPick: function (picked) {
          current = picked.id;
          if (side) side.set({ value: picked.id });
          if (nav) nav.set({ value: barValue(picked.id) });
          if (it.onPick) it.onPick(it);
        },
      });
    });
  }
  function barValue(id) {
    if (!sideMode || barItems.some(function (it) { return it.id === id; })) return id;
    return barItems.some(function (it) { return it.id === MENU_ID; }) ? MENU_ID : id;
  }
  /** Every page in a sheet from the bottom edge, grouped as the column groups them. */
  function openMenu() {
    if (menuSheet) return;
    menuSheet = sheet({
      title: spec.navLabel || words(state.title) || t('menu'),
      body: function (host) {
        sideNav({
          target: host,
          value: current,
          label: spec.navLabel,
          variant: spec.navStyle,
          // The sheet closes before the page changes, so the change is seen, not covered.
          items: allItems.map(function (it) {
            return Object.assign({}, it, { onPick: function () { if (menuSheet) menuSheet.close('pick'); it.onPick(it); } });
          }),
        });
      },
      onClose: function () { menuSheet = null; },
    });
    if (spec.navStyle === 'cards') menuSheet.el.classList.add('ak-dialog--navcards');
  }
  /** Build the navigation from its first entries: the side column in side mode, and the bar. */
  function mountNav(rawItems, value) {
    const items = linked(rawItems);
    const first = value || items[0].id;
    allItems = items;
    current = first;
    if (sideMode && sideHost) {
      side = sideNav({ target: sideHost, items: items, value: first, label: spec.navLabel, variant: spec.navStyle });
    }
    barItems = sideMode ? phoneBar(items, openMenu) : items;
    nav = bottomNav({ items: barItems, value: sideMode ? barValue(first) : value, variant: spec.navStyle === 'cards' ? 'icons' : undefined });
    root.appendChild(nav.el);
    root.classList.add('ak-app--bottomnav');
  }
  /** The side frame for an app made with nav: 'side' before it had any entries: main moves into it. */
  function enterSideMode() {
    const after = main.nextSibling;
    sideHost = el('aside', { class: 'ak-app__side' });
    main.classList.remove('ak-scroll');
    const lateFrame = el('div', { class: 'ak-app__frame ak-scroll' }, [sideHost, main]);
    root.insertBefore(lateFrame, after);
    root.classList.add('ak-app--sidenav');
    sideMode = true;
  }
  if (spec.navItems && spec.navItems.length) mountNav(spec.navItems, spec.navValue);

  const mount = resolve(spec.target, document.body);
  mount.appendChild(root);
  brand.check();
  // A full-frame app owns the page: without this the browser's default body margin leaves an
  // 8px gutter around the frame (found by the first real-browser run — no preflight resets it
  // on this track, because the kit is the only stylesheet).
  const fullFrame = mount === document.body;
  if (fullFrame) document.body.classList.add('ak-body');

  // THE AMBIENT: the one layer allowed to move at idle, behind the frame. The look decides (the
  // layer reads the look's tokens) unless the spec names a preset, and `ambient: false` opts
  // the app out. The weather switch stands beside the motion switch only while a preset is in
  // force, so an app whose look runs none shows no control for it.
  let sky = null;
  let weatherCtl = null;
  function syncWeather() {
    if (weatherCtl) weatherCtl.el.hidden = !sky || sky.preset() === 'none';
  }
  /** @param {AmbientWish} want */
  function ensureSky(want) {
    if (!sky) {
      sky = ambient(Object.assign({ target: root }, ambientSpec(want)));
      weatherCtl = weather({ kind: 'cycle' });
      weatherCtl.el.classList.add('ak-app__weather');
      bar.insertBefore(weatherCtl.el, motionBtn);
    } else {
      sky.set(Object.assign({ preset: null, alpha: null, speed: null, post: null }, ambientSpec(want)));
    }
    syncWeather();
  }
  root.addEventListener('ak-ambient-preset', syncWeather);
  if (spec.ambient !== false) ensureSky(spec.ambient);

  /** The current status card, so `status()` swaps rather than stacks. */
  let statusCard = null;
  /** Which designed state is showing, so leaving one for the content is a move rather than a
   *  replacement (a skeleton or a loading line giving way to the real screen). */
  let shownState = null;
  /** @type {any} What the shown state was given, for drawing the sign-in card again in another language. */
  let shownWith = null;

  /**
   * Show one designed state (or clear them all with 'none'/'ready'). The states are the kit's,
   * so an Atelier app never ships a grey box or a bare "Error" string.
   * @param {'loading'|'ready'|'empty'|'error'|'signin'|'none'} kind
   * @param {{ title?: string, hint?: string, onRetry?: () => void }} [opts]
   */
  function status(kind, opts) {
    const o = opts || {};
    const leaving = shownState;
    shownState = kind;
    shownWith = opts;
    if (statusCard) { statusCard.destroy(); statusCard = null; }
    clear(statusHost);
    if (kind === 'none' || kind === 'ready') {
      statusHost.hidden = true;
      // SKELETON TO CONTENT IS A MOVE, not a replacement. The app fills `main` right after this
      // call returns (status('ready') then render is the shape every Atelier app is written in),
      // so the entrance is queued for the next frame, when what it is choreographing exists.
      if (leaving && leaving !== 'ready' && leaving !== 'none' && typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(function () { enter(main); });
      }
      return;
    }
    statusHost.hidden = false;
    if (kind === 'loading') {
      statusHost.appendChild(el('div', { class: 'ak-loading', role: 'status', 'aria-live': 'polite' }, [
        el('span', { class: 'ak-loading__pulse', 'aria-hidden': 'true' }),
        el('span', { text: o.title || t('loading') }),
      ]));
      return;
    }
    const kinds = {
      empty: { title: o.title || t('empty'), hint: o.hint || t('emptyHint') },
      error: { title: o.title || t('loadFailed'), hint: o.hint || t('loadFailedHint') },
      // The sign-in card PRESENTS THE APP: its own name as the title and, when the app gave one,
      // its tagline before the how-to — a first visitor learns what this is, not only that a
      // login exists. (The second AEB review met a bare system sentence on an empty page.)
      // An app that was updated and asks for a new permission is not a signed-out page: the person
      // is signed in on the node, so the card says what the app asks and where to allow it.
      // The card carries its own button (signIn(), the node's window), so a first visitor does not
      // hunt for the account button in the corner; `signInWhy` is the app's reason for the account.
      signin: {
        title: o.title || words(state.title),
        hint: o.hint != null ? o.hint
          : (spec.tagline ? words(spec.tagline).replace(/([^.!?…:])\s*$/, '$1.') + ' ' : '') + (consentAsked()
            ? t('consentAsk') + ' ' + t('consentAskSeeFirst')
            : (spec.signInWhy ? words(spec.signInWhy) : t('signIn'))),
      },
    };
    const chosen = kinds[kind] || kinds.error;
    const signInAction = kind === 'signin' && canSignIn()
      ? { label: consentAsked() ? t('consentAction') : t('signInAction'), onClick: openSignIn }
      : null;
    statusCard = emptyState({
      target: statusHost,
      tone: kind === 'error' ? 'error' : 'quiet',
      title: chosen.title,
      hint: chosen.hint,
      action: kind === 'error' && o.onRetry ? { label: t('retry'), onClick: o.onRetry } : signInAction,
    });
    const sign = kind === 'signin' ? brand.signInMark() : null;
    const spot = sign && statusCard.el.querySelector('.ak-empty__mark');
    if (sign && spot) spot.replaceWith(sign);
    // What the app is can be read before signing in.
    const about = kind === 'signin' ? help.signInButton() : null;
    if (about) {
      const row = /** @type {HTMLElement} */ (statusCard.el.querySelector('.ak-empty__actions'));
      row.hidden = false;
      row.appendChild(about);
    }
  }

  /** Whether the page's auth library can open the node's sign-in window. */
  function canSignIn() {
    const a = auth();
    return !!(a && typeof a.signIn === 'function');
  }

  /** The card's button: the node's own sign-in window; the shell's poll then catches the session. */
  function openSignIn() {
    const a = auth();
    if (!a || typeof a.signIn !== 'function') return;
    Promise.resolve(a.signIn()).then(function () { tryBoot(); }, function (e) {
      console.warn('[atelier] signIn did not open', e);
    });
  }

  // ── Login boot ─────────────────────────────────────────────────────────────────────────────
  // Mount the pill when the auth library is on the page, then poll: the app-origin silent login
  // resolves asynchronously and may never fire onLogin, so a poll is the only boot that always
  // catches the session. Booting is once; logout re-arms it.
  const requireLogin = spec.requireLogin !== false;
  let readySaid = false;   // requireLogin off: onReady has run, so a later session goes to onSession
  let pollTimer = null;
  let graceTimer = null;

  function auth() {
    const ns = /** @type {any} */ (window).AIMEAT;
    return ns && ns.auth ? ns.auth : null;
  }

  /** Whether the app was updated and asks for a permission the person has not given yet. */
  function consentAsked() {
    const a = auth();
    return !!(a && typeof a.pendingConsent === 'function' && a.pendingConsent());
  }

  function tryBoot() {
    if (booted) return;
    const a = auth();
    const session = a && typeof a.getSession === 'function' ? a.getSession() : null;
    if (session && session.jwt) {
      booted = true;
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
      root.classList.remove('ak-app--gate');
      status('none');
      if (spec.onReady) spec.onReady(session);
      help.ready();
    }
  }

  function startBoot() {
    const a = auth();
    if (a && typeof a.mountLoginButton === 'function') {
      a.mountLoginButton(pill, {
        onLogin: function () { tryBoot(); },
        // An app open to signed-out visitors starts once, with whatever session stood then. A
        // session that appears after that (a restore that finished late, a sign-in) reaches it here.
        onSession: function (session) { if (!requireLogin && readySaid && spec.onSession) spec.onSession(session); },
        onLogout: function () {
          // Auth also emits logout when it discards a stale stored session. Public apps
          // remain booted; their onLogout hook can clear any account-specific content.
          if (requireLogin) {
            booted = false;
            root.classList.add('ak-app--gate');
            status('signin');
            help.gone();
          }
          if (spec.onLogout) spec.onLogout();
          if (requireLogin) armPoll();
        },
      });
    }
    // The app was updated and asks for a new permission: the answer is known, so the card says so at
    // once rather than after the sign-in grace. The poll keeps running; the grant boots the app.
    if (a && typeof a.on === 'function') {
      a.on('consent-needed', function () {
        if (booted || !requireLogin) return;
        if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
        status('signin');
      });
    }
    // The node gives no answer and somebody signed in on this browser before: an app that keeps a
    // copy of its data on the device opens it for that person. The gate leaves; the app is not
    // booted, so the session that arrives when the network returns still reaches onReady.
    if (a && typeof a.on === 'function' && spec.onOffline) {
      a.on('offline', function (who) {
        if (booted && requireLogin) return;
        if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
        root.classList.remove('ak-app--gate');
        status('none');
        spec.onOffline(who);
      });
    }
    if (!requireLogin) {
      booted = true;
      status('none');
      if (spec.onReady) spec.onReady(a && a.getSession ? a.getSession() : null);
      readySaid = true;
      help.ready();
      return;
    }
    status('loading');
    // While the boot gate is up the status card IS the page: centered, with the empty main
    // hidden, so a signed-out first visit is a designed screen rather than a card floating over
    // 700px of nothing (the second AEB review's words).
    root.classList.add('ak-app--gate');
    armPoll();
    tryBoot();
    // A signed-out visitor is a STATE, not an endless load: when the silent login has produced
    // nothing by the end of the grace, show the designed sign-in card. The poll keeps running,
    // so a login through the pill still boots the app the moment it lands.
    graceTimer = setTimeout(function () {
      graceTimer = null;
      if (!booted) status('signin');
    }, SIGNIN_GRACE_MS);
  }

  function armPoll() {
    if (pollTimer) return;
    pollTimer = setInterval(function () {
      tryBoot();
      if (booted && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }, BOOT_POLL_MS);
  }

  const stopLang = i18n.onChange(function () {
    nameTheApp();
    if (footer) footer.textContent = words(spec.footer);
    if (shownState === 'signin') status('signin', shownWith);
    motionBtn.setAttribute('title', motionLabel());
    motionBtn.setAttribute('aria-label', motionLabel());
  });

  // Deferred one tick ON PURPOSE: with requireLogin off — or a session already live when app()
  // is called — a synchronous boot would fire onReady before app() has RETURNED, and the host's
  // handle variable is still undefined inside its own onReady. The browser gate caught exactly
  // that on the first verification run.
  setTimeout(startBoot, 0);

  return {
    el: root,
    main: stage ? stage.surface : main,
    controls: stage ? stage.body : null,
    stage: stage && stage.body ? { setOpen: stage.setOpen, setTitle: stage.setTitle } : null,

    /** @param {{ title?: string|(() => string), look?: string, density?: 'comfortable'|'compact',
     *    quiet?: boolean, ambient?: AmbientWish }} patch */
    set(patch) {
      if (!patch) return;
      if (patch.title != null) { state.title = patch.title; nameTheApp(); }
      // The ambient follows the same door as the constructor: false switches the layer to
      // none, a preset or a wish overrides the look, null hands the decision back to it.
      if ('ambient' in patch) {
        if (patch.ambient === false) { if (sky) { sky.set({ preset: 'none' }); syncWeather(); } }
        else ensureSky(patch.ambient);
      }
      if (patch.look != null && patch.look !== state.look) {
        state.look = patch.look;
        const dress = function () { root.setAttribute('data-ak-look', state.look); brand.check(); };
        // A LOOK is the whole surface changing its mind at once: face, colours, corners and
        // pace. Seen half-done it reads as a page breaking, so the halves close over it, the
        // attribute changes behind them, and they part on the new look. `quiet: true` is the way
        // out for an app changing the look while nobody is looking at the result.
        if (patch.quiet) { dress(); } else {
          const cover = curtain({ kind: 'halves', colour: 'accent' });
          cover.cover()
            .then(dress)
            .then(function () { return cover.uncover(); })
            .then(function () { cover.destroy(); }, function (err) { cover.destroy(); throw err; });
        }
      }
      // Density is token-driven, so it is free: compact tightens padding and gaps while the
      // touch minimum stays untouched — a preference, never an accessibility trade.
      if (patch.density != null) root.classList.toggle('ak-app--compact', patch.density === 'compact');
    },

    status: status,
    t: t,
    i18n: i18n,
    /** The app's navigation (the side column and the phone's bottom bar together): move the
     *  mark with `set({ value })`, change the counts with `set({ items })`. Null without navItems. */
    get nav() {
      // Without entries the navigation is null, as before, except for an app made with
      // nav: 'side': its first set({ items }) builds the column and the bar, which the app could
      // not do before (appdev pitfall atelier/atelier-kit-migration-traps, part 1).
      if (!nav && spec.nav !== 'side') return null;
      return {
        /** @param {{ value?: string, items?: any[] }} patch */
        set(patch) {
          if (!patch) return;
          if (!nav) {
            if (!patch.items || !patch.items.length) return;
            if (!sideMode) enterSideMode();
            mountNav(patch.items, patch.value);
            return;
          }
          const next = patch.items ? linked(patch.items) : null;
          if (next) { allItems = next; barItems = sideMode ? phoneBar(next, openMenu) : next; }
          if (patch.value != null) current = patch.value;
          if (side) side.set({ value: patch.value, items: next || undefined });
          if (nav) nav.set({ value: patch.value != null ? barValue(patch.value) : undefined, items: next ? barItems : undefined });
        },
      };
    },
    get ambient() { return sky; },
    get weather() { return weatherCtl; },
    /** The app's tour (tour.js): the one it handed over or the one its #aimeat-tour made; null without. */
    get tour() { return help.tour; },
    /** The app's introduction (introduction.js), or null. */
    get introduction() { return help.introduction; },
    /** The bar's one Help button and its menu (help-menu.js), or null when the app did not ask for it. */
    get helpMenu() { return help.menu; },

    destroy() {
      stopLang();
      stopHeading();
      brand.destroy();
      help.destroy();
      window.removeEventListener('ak-motion', syncMotion);
      root.removeEventListener('ak-ambient-preset', syncWeather);
      if (sky) sky.destroy();
      if (weatherCtl) weatherCtl.destroy();
      bar.removeEventListener('click', onBarClick, true);
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
      if (statusCard) statusCard.destroy();
      if (stage) stage.destroy();
      if (nav) nav.destroy();
      if (side) side.destroy();
      if (fullFrame) document.body.classList.remove('ak-body');
      if (root.parentNode) root.parentNode.removeChild(root);
    },
  };
}
