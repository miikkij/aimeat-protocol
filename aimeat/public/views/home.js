/**
 * @file public/views/home.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description KOTI — the home. The front room: what is going on, with a door to each control. The
 *   whole machine room (settings and controls, public/views/profile/) sits one click behind it, and
 *   nothing there is touched by this side.
 *
 *   THE FINISHED HOME IS NO LONGER DRAWN HERE. It is a layout the operator can arrange, rendered by
 *   views/surface/renderer.js from the blocks this node declares. What that layout says by default
 *   is exactly what this file used to draw, so a node nobody has configured looks unchanged — and an
 *   operator who wants a home without a shop, or with their own words in it, no longer needs us.
 *
 *   WHAT STAYS HERE: who the page is for (the session), which of the two homes to show, the settings
 *   dialog (a modal over the whole surface), and the shared task-and-connection journey.
 * @structure default HomeView; shared HomeJourney and HomeSettingsDialog
 * @usage routed at /v1/home by spa.html (and portal.ts spaRoutes, or F5 is a 404)
 * @version-history
 *   2026-12-29: The blocks get the page's toast (`ctx.showToast`): what came of a press on a row that the
 *     live update then takes away (security review portion 90).
 *   2026-12-26: The new view (focus-home.js) for an account that has it on: `view.active` of the home
 *     state. This page picks the view; the current one is drawn as before.
 *   2026-12-27: Moved from views/home/ (folder boundaries).
 *   2026-12-25: Signed out, "Sign in" opens the sign-in dialog on this page; it went to the front page.
 *   2026-12-22: The next message starts its own time in the toast (components/Toast.js useToastState).
 *   2026-12-20: The home has one h1, visually hidden: the menu word "Home" (WCAG 1.3.1, 2.4.6).
 *   2026-12-13: A visitor from another server (session `federated`) gets the visitor's page
 *     (visitor.js) in place of the account's home, whose owner-only reads answered the visitor
 *     "Your home could not be loaded". The account's home is keyed by the account: signing in on this
 *     page left it loading, because its reads had run signed out and did not run again. Signed out,
 *     the way in is drawn without the account's home, so none of its refused reads run.
 *   2026-12-13: "Rakennamme kanssasi" (build-with-you.js) stands after the layout's blocks, above the
 *     system updates: on a sold place it was the first block, above what waits for the owner.
 *   2026-12-10: A new account's welcome on every node, above the next step (welcome.js, which replaces
 *     customer-welcome.js): it leaves when an AI of the person acknowledges it, not when it connects
 *     (wish-uuden-k-ytt-j-n-tervetuloviesti-kotin-kym-ss).
 *   2026-12-02: The finished home's sections close to one row and stand in the person's own order
 *     (views/home/home-fold.js, home.prefs): the rail opens a closed section it moves to, its
 *     Pages list closes or opens every section, and the home settings list the sections to move.
 *   2026-12-02: A store's node draws no morning digest card of its own: the offer is the agent step of
 *     the getting-started path (buyer-steps.js; Solo walk, B5).
 *   2026-11-28: A new person's home has one next step at the top with one loud action: the wish card
 *     while a wish waits, otherwise the path's next stage (NextStep, journey-roads.js); the steps lower
 *     on the page then name no second one (usability review of the new person's home).
 *   2026-11-28: A wish typed on the front page that the chat could not take is the first thing on the
 *     home, with connecting the AI and the message for it (wish-task.js; decided 2026-11-28, Jouni).
 *   2026-11-27: The system updates (news-band.js) are one closed row at the end of the home, after
 *     the layout's blocks, so what waits for the person and their work come first; still outside the
 *     block list, so no layout removes it.
 *   2026-11-25: What is new since the last look (news-band.js) stands under the nameplate and what
 *     waits for the person, when those two lead the layout; in any other layout it is first as before.
 *     It is still drawn outside the layout's block list, so no layout can remove it.
 *   2026-11-20: The rail's pages lead to the new entry first ("Start something bigger", /v1/goal-start).
 *   2026-11-14: The finished home has the contents rail beside it (components/ContentsRail.js): its
 *     drawn sections as numbered links with their counts, and the ways on (all system updates, the
 *     home settings, Settings & Controls). The operator turns it off in Admin > Portal > Home; the
 *     onboarding home has none (Jouni's design review, 2026-11-14).
 *   2026-11-09: The frame first. Until /v1/home/state answers, the home this account had on its last
 *     visit in this browser picks the layout, so the frame and every block's place draw at once; each
 *     place shows its heading and the loading line until its data arrives (renderer `placeholders`,
 *     Jouni's choice of 2026-11-09). A first visit in a browser waits for the state as before.
 *   2026-11-04: /v1/home?settings=1 opens the settings dialog: the name in the login pill links there
 *     (Jouni, 2026-11-04). Closing takes the parameter out of the address, so a reload stays closed.
 *   2026-11-02: Under the change-log band, on a customer's node, "Sillä aikaa kun olit poissa"
 *     (away.js): what happened while the buyer was away (Jouni, 2.11 00.52, three visits).
 *   2026-11-02: Under the welcome, on a customer's node, the first visit's morning digest offer and the
 *     third visit's work made for the person (morning-digest.js, made-for-you.js, timed by visits.js;
 *     the three-visits plan, items a and c; Jouni, 2026-11-02).
 *   2026-11-01: Under the welcome, on a customer's node, "Rakennamme kanssasi" (build-with-you.js):
 *     the offer once the node opens it, then the request's place in the queue (Jouni, 1.11 16.22).
 *   2026-10-31: The welcome takes no navigate: its sentence field went with v31 K26. It leaves once the
 *     getting-started steps say the AI is connected, not only after the full first-connection proof:
 *     the v32 shots showed "connect your AI" above a ticked "Yhdistä tekoälysi".
 *   2026-10-29: On a customer's node the first home opens with the welcome (customer-welcome.js):
 *     what they bought, three steps, one sentence, orders and support (UX review 2026-10-29, B).
 *   2026-10-18: The home opens with what is new since the person last looked (news-band.js), above
 *     the layout, so no layout can hide it before it is read.
 *   2026-10-16: The layout's passages carry their records (freeformProvenance), for the AI label.
 *   2026-09-27: "Sign in" is the Loud component and the failure line the ToastBox (held, said as a
 *     status), the same markup; the page writes no class (page group G9, a move).
 *   2026-09-23: The page is composed from library components (PageFrame, PageIntro, ErrorNote,
 *     ActionRow), which emit the markup this file wrote (UI consolidation phase 1, a move).
 *   2026-09-23: Composed from the shared parts in css/parts.css and css/parts-steps.css (class names by role, values moved from views/home.css unchanged; UI consolidation slice 1).
 *   2026-09-14: The failure line is the site's shared toast (theme.css), held for its six seconds.
 *   2026-09-09: Home journey starts with a connected AI; useful prompts and account settings are within reach.
 *   v3.0.0 — 2026-08-26 — The finished home renders through the surface layout engine. The eleven
 *     fetches and the raw aimeat-live-update listener that re-ran all of them on any event of any
 *     kind are gone: each block reads what it needs and re-reads on the domains that can change it.
 *     The onboarding home is untouched and still drawn here, now handed to the engine as one block.
 *   v2.6.1 — 2026-08-23 — Em-dash swept from the webpage fallback line (banned in every surface).
 *   v2.6.0 — 2026-08-23 — The finished home reads as BANDS: the status pieces under the nameplate,
 *     then three ruled bands (what you have made, with the apps row inside it · what you could
 *     set up, with the playbooks and the tried-so-far row · what has happened). Jouni, on his own
 *     account: eight blocks at one weight and no edge between them, the eye settled nowhere.
 *   v2.5.0 — 2026-08-19 — Playbooks (folded, from /v1/home/state) and the trust line at the foot.
 *   v2.4.0 — 2026-08-19 — Prod round: the "Your home is up and running" hero is gone (this is the
 *     dashboard; the nameplate already says who and the pieces say what), the mat line calls the
 *     thing what it is (your AI-made webpage), the nameplate carries the person's GHII address
 *     with a plain-words explainer, own apps come from the paginated listApps() so a big node
 *     cannot page them away, and a prefs write can no longer stomp a not-yet-loaded record.
 *   v2.3.0 — 2026-08-18 — The status pieces moved to status-parts.js and the view answers Jouni's
 *     round on his real account: the mailbox with its flag, the fleet as one line instead of a
 *     worst-agent hero card, stars + folds on the chip lists, the favourite-apps row, the avatar
 *     on the nameplate, and the framed centre column.
 *   v2.2.0 — 2026-08-18 — The home shows what is RELEVANT TO YOU: the shared spaces you belong to
 *     and the knowledge packages you made, by name; which mind answers in the chat; and an
 *     achievements strip derived from the account's real state.
 *   v2.1.0 — 2026-08-18 — Things({usage}): what the person has made, each count a door to its
 *     surface, between the agent card and the feed.
 *   v2.0.0 — 2026-08-18 — The finished home turns from an instruction sheet into a STATUS VIEW.
 *   v1.1.0 — 2026-08-16 — The install suggestion renders in both states: the browser never proposes
 *     installing on its own, so the home does.
 *   v1.0.0 — 2026-08-07 — Initial (remake phase 3).
 */
import { h } from 'preact';
import { useState, useCallback, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { useSession } from '/js/use-session.js';
import { getSession, openSignIn } from '/js/services/auth.js';
import { swallowed } from '/js/swallowed.js';
import { connect, disconnect, onUpdate, offUpdate } from '/lib/live-updates.js';
import { Spinner } from '/components/Spinner.js';
import { PageFrame } from '/components/PageFrame.js';
import { PageIntro } from '/components/PageIntro.js';
import { ErrorNote } from '/components/ErrorNote.js';
import { ActionRow } from '/components/ActionRow.js';
import { Loud } from '/components/Action.js';
import { ToastBox, useToastState } from '/components/Toast.js';
import { HomeJourney } from './home/journey.js';
import NewsBand from '/views/home/news-band.js';
import { HomeSettingsDialog } from '/views/home/settings-dialog.js';
import { SurfaceRenderer, useSurfaceLayout } from '/views/surface/renderer.js';
import { useHomeFold } from '/views/home/home-fold.js';
import { useHomeState } from '/js/home-state.js';
import { Welcome } from './home/welcome.js';
import { VisitorHome } from './home/visitor.js';
import { WishTask, useWaitingWish } from './home/wish-task.js';
import { NextStep } from './home/journey-roads.js';
import { customerNode } from '/js/site.js';
import { AwayCard } from './home/away.js';
import { BuildWithYou } from './home/build-with-you.js';
import { MadeForYouOffer } from './home/made-for-you.js';
import { useHomeVisit } from './home/visits.js';
import { FocusHome, FocusStart, isStarting } from './home/focus-home.js';
import { useHomePrefs } from '/js/home-prefs.js';
import { rememberView, useHomeView } from '/js/home-view.js';
import { Rail } from '/components/Rail.js';
import { railFold } from '/components/SettingsPage.js';
import { useRailSections, contentsRail, readSections } from '/components/ContentsRail.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
const addressAsksForSettings = () => new URLSearchParams(location.search).get('settings') === '1';

/** Which home an account had when it last opened it in this browser: true (the finished home),
 *  false (the onboarding one), or null (never here, or storage refused). A per-browser convenience:
 *  the state from the server always decides once it answers. */
const homeHintKey = (owner) => `aimeat.home.initialized.${owner}`;
function rememberedHome(owner) {
  if (!owner) return null;
  let v = null;
  // Storage refused (a private window): nothing remembered, so the page waits for the state.
  try { v = localStorage.getItem(homeHintKey(owner)); } catch (err) { swallowed('home: remembered home', err); }
  return v === '1' ? true : v === '0' ? false : null;
}
function rememberHome(owner, initialized) {
  try { localStorage.setItem(homeHintKey(owner), initialized ? '1' : '0'); } catch (err) { swallowed('home: remember home', err); }
}


/** The home: the visitor's page for a person of another server, the account's home for everyone else. */
export default function HomeView({ navigate }) {
  const session = useSession();
  // Signed out: the way in, and none of the account's reads, which would only be refused.
  if (!session) {
    return html`
      <${PageFrame}>
        <${PageIntro} title=${tr('home.signInTitle', 'Sign in')}
          sub=${tr('home.signInDesc', 'Sign in to see where you left off.')} />
        <${ActionRow}>
          <${Loud} onClick=${() => openSignIn(navigate)}>
            ${tr('home.signIn', 'Sign in')}
          <//>
        <//>
      <//>`;
  }
  // A visitor holds no account here, and the account's home reads only an account's data.
  if (session.federated) return html`<${VisitorHome} session=${session} />`;
  // Keyed by the account, so a sign-in made on this page starts the home again with the account's
  // reads; its hooks read once when they mount, and the signed-out reads had been refused.
  return html`<${AccountHome} key=${session.owner || ''} navigate=${navigate} />`;
}

function AccountHome({ navigate }) {
  const session = useSession();
  const { state, journey, view, ready: stateReady } = useHomeState();
  // The page asks to connect an AI until one has: by the same test the getting-started steps tick
  // "connected" with (any AI of theirs has reached this node), so the two never disagree.
  const connected = !!state?.initialized || !!journey?.stages?.find((s) => s.id === 'connect')?.done;
  const [settingsOpen, setSettingsOpen] = useState(addressAsksForSettings);
  const [toast, say] = useToastState({ hold: true });
  // The wish waiting in this tab, in step with the wish card's own removal (wish-task.js).
  const [wish] = useWaitingWish();

  // The login pill's name links to /v1/home?settings=1 from every page. On this page the view stays
  // mounted, so it follows the address on the SPA's navigation event and on back and forward.
  useEffect(() => {
    const follow = () => setSettingsOpen(addressAsksForSettings());
    window.addEventListener('aimeat-navigated', follow);
    window.addEventListener('popstate', follow);
    return () => {
      window.removeEventListener('aimeat-navigated', follow);
      window.removeEventListener('popstate', follow);
    };
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    const url = new URL(location.href);
    if (url.searchParams.has('settings')) {
      url.searchParams.delete('settings');
      history.replaceState(history.state, '', url);
    }
  }, []);

  // Which home to show decides which layout to read, and both are read before either is needed:
  // switching between them mid-session must not blank the page while a second fetch runs.
  // Until the state answers, the home this account had on its last visit in this browser decides,
  // so the frame and the blocks' places draw at once instead of one spinner for the whole page.
  const owner = session?.owner ?? '';
  const answered = stateReady && state ? !!state.initialized : null;
  const initialized = answered ?? rememberedHome(owner);
  useEffect(() => {
    if (answered !== null && owner) rememberHome(owner, answered);
  }, [answered, owner]);
  const finished = useSurfaceLayout('home');
  const onboarding = useSurfaceLayout('home-onboarding');
  // The new view (focus-home.js) or the current one: the server's answer, and until it comes the view
  // this browser remembers for the account. A buyer who is still starting keeps the current page,
  // whose steps are the store's own (buyer-steps.js).
  const shownView = useHomeView(owner);
  const { prefs, ready: prefsReady, writePrefs } = useHomePrefs();
  useEffect(() => { if (view?.active) rememberView(owner, view.active); }, [view?.active, owner]);
  const starting = isStarting(state, prefs);
  const focus = (view?.active ?? shownView) === 'focus' && !(customerNode() && starting);
  const surface = initialized || focus ? finished : onboarding;
  // Which visit this is: the store's place times its two offers by it (visits.js).
  const visit = useHomeVisit(!!session);
  // The contents rail reads the sections the page column has drawn (components/ContentsRail.js).
  const [railRoot, setRailRoot] = useState(null);
  const railSections = useRailSections(railRoot);
  // The person's own fold and order of the sections (views/home/home-fold.js, home.prefs).
  const fold = useHomeFold();
  // The page column when there is no rail: the home settings list its sections from it.
  const [pageRoot, setPageRoot] = useState(null);

  // One line of feedback for the settings dialog, and only for things that went wrong: the steps
  // themselves report by changing, which is louder than a message that fades. A row that goes when it is
  // decided cannot, so the blocks get `say` itself (ctx.showToast).
  const showToast = useCallback((msg) => say(msg, 'error'), [say]);

  const openSettings = useCallback(() => setSettingsOpen(true), []);

  // THE LIVE STREAM, WHICH THIS SURFACE NEVER OPENED. Three blocks under this page register an
  // `aimeat-live-update` listener -- the history feed, the agent step and the welcome mat -- and
  // nothing here ever called connect(), so not one of them had ever fired. Worse, arriving here
  // from the profile ran ITS cleanup, so the stream that WAS open closed on the way in: the home
  // was the one surface where a change made elsewhere never showed up until a reload. The wiring is
  // the profile's, verbatim, because it is the same subscription. Review item 7.1, 2026-09-06.
  useEffect(() => {
    if (!session) return;
    const notifyBlocks = (domains) => {
      window.dispatchEvent(new CustomEvent('aimeat-live-update', { detail: { domains } }));
    };
    connect(() => getSession()?.jwt);
    onUpdate(notifyBlocks);
    return () => {
      offUpdate(notifyBlocks);
      disconnect();
    };
  }, [session]);

  // A first visit in this browser has nothing remembered, and waits for the state as before.
  // The page's one h1 (WCAG 1.3.1, 2.4.6): the home's design shows no heading of its own, so a
  // screen reader hears the menu word and the eye sees nothing new. Signed in only, so no search
  // engine reads it.
  const heading = html`<h1 class="visually-hidden">${tr('nav.home', 'Home')}</h1>`;
  // The new view waits for the state and the preferences: they decide which of its two pages it is.
  if ((!stateReady && (focus || initialized === null)) || (focus && !prefsReady) || !surface.ready) {
    return html`<${PageFrame} loading=${true}>${heading}<${Spinner} /><//>`;
  }

  if (stateReady && !state) {
    return html`
      <${PageFrame}>
        ${heading}
        <${ErrorNote} text=${tr('home.loadFailed', 'Your home could not be loaded just now. Try again in a moment.')} />
      <//>`;
  }

  // What a block cannot fetch for itself: who is signed in, where the router goes, the way into the
  // settings dialog this view owns, and the step machine, which is state this view already holds.
  const ctx = {
    session,
    navigate,
    showToast: say,
    openSettings,
    // On the onboarding home the next step stands at the top of the page (the wish card or NextStep),
    // so the path inside the steps does not name a second one.
    renderSteps: () => html`<${HomeJourney} nextAbove=${true} />`,
  };
  // A new person's home has ONE next step at the top with one loud action: the waiting wish when
  // there is one (its card is that step), otherwise the path's next stage. A buyer's steps carry
  // their own "Next" button (buyer-steps.js), so a store-sold node draws none here.
  const nextStepOnTop = !initialized && !wish && !customerNode();

  // The contents rail: on the finished home, unless the operator turned it off in Admin > Portal >
  // Home (the layout's `contentsMenu`). The onboarding home has its steps instead (Jouni, 2026-11-14).
  // The new view has the same rail (Jouni, 2026-12-26), except on its starting page.
  const withRail = (focus ? !starting : !!initialized) && surface.layout?.contentsMenu !== false;
  // The sections the person can close and move: those the layout draws with a heading, in the order
  // they stand on the page (the rail's list, without the system updates, which keep their own place).
  // Without the rail (the operator turned it off) the page column is read the same way, unnumbered.
  const layoutKeys = new Set((surface.layout?.blocks ?? []).map((b) => b.key));
  const drawnSections = withRail ? railSections : (pageRoot ? readSections(pageRoot) : []);
  const foldRoot = withRail ? railRoot : pageRoot;
  const homeSections = drawnSections.filter((s) => layoutKeys.has(s.key)).map((s) => ({
    key: s.key,
    label: s.label,
    // Closed on the page as it stands: the person's choice, or a section whose work is done.
    shut: !!foldRoot?.querySelector(`[data-rail="${CSS.escape(s.key)}"].surface-fold--shut`),
  }));
  const allShut = (shut) => fold.setAll(homeSections.map((s) => s.key), shut);
  const rail = withRail ? contentsRail({
    title: tr('home.rail.title', 'On your home'),
    sections: railSections,
    // A press on a closed section opens it where the page moves to.
    // A section closed because its work is done is closed by its own facts, so the page is asked.
    onGo: (key) => {
      if (foldRoot?.querySelector(`[data-rail="${CSS.escape(key)}"].surface-fold--shut`)) fold.setShut(key, false);
    },
    pagesLabel: tr('home.rail.pages', 'Pages'),
    pages: [
      homeSections.length > 1 && { key: 'fold-shut', label: tr('home.fold.allShut', 'Close every section'), mark: '', count: '', onClick: () => allShut(true) },
      homeSections.length > 1 && { key: 'fold-open', label: tr('home.fold.allOpen', 'Open every section'), mark: '', count: '', onClick: () => allShut(false) },
      // The new entry: what the person wants, in their own words, and one message for their AI.
      { key: 'goal-start', label: tr('home.rail.goalStart', 'Start something bigger'), onClick: () => navigate('/v1/goal-start') },
      { key: 'updates', label: tr('home.rail.allUpdates', 'All system updates'), onClick: () => navigate('/v1/changelog') },
      { key: 'home-settings', label: tr('home.settings.open', 'Home settings'), onClick: openSettings },
      { key: 'controls', label: tr('nav.profile', 'Settings & Controls'), onClick: () => navigate('/v1/profile') },
    ],
  }) : null;

  const page = focus ? (starting
    ? html`<${FocusStart} session=${session} state=${state} journey=${journey} navigate=${navigate}
        showToast=${say} openSettings=${openSettings} writePrefs=${writePrefs} />`
    : html`<${FocusHome} Renderer=${SurfaceRenderer} session=${session} state=${state} journey=${journey} prefs=${prefs} writePrefs=${writePrefs}
        surface=${surface} ctx=${ctx} fold=${fold} visit=${visit} navigate=${navigate} />`)
    : html`
      ${/* A wish typed on the front page that the chat could not take: the first task, first on the
            page, outside the layout's blocks so no layout hides it; nothing without a wish (wish-task.js). */''}
      <${WishTask} connected=${connected} journey=${journey} />
      ${/* A new account's welcome on every node: where things are, how to start, and the prompt with
            which their AI acknowledges it (welcome.js). Its copy is the loud action only where no
            other next step is drawn. */''}
      <${Welcome} session=${session} loud=${!nextStepOnTop && !wish && !customerNode()} />
      ${nextStepOnTop && html`<${NextStep} journey=${journey} />`}
      ${/* A buyer back after a while away: what their agents did and what the node said meanwhile
            (away.js); nothing on a first visit or anywhere else. */''}
      <${AwayCard} />
      ${/* On the same node, from the third visit, one piece of work made from the person's profile
            (made-for-you.js); the morning digest is the agent step of the getting-started path. */''}
      <${MadeForYouOffer} visit=${visit} />
      <${SurfaceRenderer}
        layout=${surface.layout}
        freeform=${surface.freeform}
        freeformProvenance=${surface.freeformProvenance}
        ctx=${ctx}
        locale=${getLocale()}
        placeholders=${true}
        fold=${initialized ? fold : null} />
      ${/* On the same node, once the node opens it: "Rakennamme kanssasi", the offer and then the
            request's way through the queue (build-with-you.js). After the layout's blocks, so what
            waits for the person and their package's start come first. */''}
      <${BuildWithYou} />
      ${/* The system updates are one row at the end, outside the layout's blocks so no layout removes
            it: the home leads with what waits for the person and their work (news-band.js). */''}
      <${NewsBand} key="news" session=${session} navigate=${navigate} />`;

  return html`
    <${PageFrame} width=${withRail ? 'rail' : 'wide'}>
      ${/* The new view's starting page greets the person in an h1 of its own. */''}
      ${!(focus && starting) && heading}
      ${withRail ? html`
        ${rail && railFold([rail])}
        <div class="og-grid">
          <div class="og-main og-main--flow" ref=${setRailRoot}>${page}</div>
          ${/* An empty column while no section has drawn keeps the page column at its width. */''}
          ${rail ? html`<${Rail} ...${rail} />` : html`<div></div>`}
        </div>` : html`<div class="surface-fold-root" ref=${setPageRoot}>${page}</div>`}
      <${HomeSettingsDialog} open=${settingsOpen} onClose=${closeSettings}
        session=${session} showToast=${showToast}
        sections=${focus ? (starting ? [] : homeSections) : (initialized ? homeSections : [])} fold=${fold} />
      <${ToastBox} toast=${toast} hold role="status" />
    <//>`;
}
