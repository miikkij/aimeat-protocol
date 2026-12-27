/**
 * @file fleet.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Agents section: every agent this account has, in one place, with the one reading
 *   that did not exist anywhere before it — whether each one can still sign in.
 *
 *   WHY THIS PAGE. The profile's Agents tab shows what an agent IS: its tags, its trust, its tasks.
 *   It cannot show what an agent's owner most needs to know, which is that twelve of them stopped
 *   working three weeks ago and nothing said so. A v1 agent's credential runs out silently: the row
 *   still renders, the trust score is still there, and the agent is simply gone. So the fleet's
 *   heading is a count of what needs attention, and the default filter is that count.
 *
 *   IT ADDS NOTHING AND REMOVES NOTHING FROM THE PROFILE. Every row links into the existing agent
 *   card, which is where the per-agent detail already lives and stays. This page answers "which
 *   one should I look at"; that one answers "what about it".
 *
 *   TWO CREDENTIAL FAMILIES, SHOWN AS TWO. A key-and-card agent has no expiry to report — it mints
 *   a credential when it needs one — and a device-token agent has a date. Showing one word for both
 *   would hide the difference that decides what a person does next.
 *
 *   ONE SENTENCE IS SAID ONCE. Fifty-two agents whose credential ran out carry the same three lines
 *   fifty-two times, and a person reading that is reading one fact rendered fifty-two ways. The
 *   rows are grouped by the state they are in; the sentence sits on the group, and the row carries
 *   only what differs from its neighbours. The same argument retires the per-row GAII: it is the
 *   agent's name plus an owner and node identical on every row, so it is on the name's tooltip and
 *   the account line, not stamped in monospace sixty-eight times.
 *
 * @structure groupNote/rowDetail/metaLine · MigrateFold · FleetView (default)
 * @usage routed at /v1/fleet by spa.html and routes/portal.ts, and embedded as the "Your agents"
 *   section of Settings & Controls via views/profile/fleet-tab.js, which passes `embedded`.
 * @version-history
 *   v2.7.0 -- 2026-12-26 -- `onOpenAgent`: the Agents page's new view holds this list too, and a row
 *     opens the agent on that page (views/agents-hub/hub-all.js).
 *   v2.6.0 -- 2026-11-27 -- Usability round 3. The list comes first, with this week's work at its top;
 *     the offer of a new sign-in (MigrateBanner) is MigrateFold, one closed row under the list that
 *     says whether the connector it needs runs (`signinNum` numbers it on the Settings page). "Needs
 *     attention" is agentNeedsAttention (js/services/agents.js), the rule the Agents page counts with:
 *     it counted only a sign-in that cannot work, the Agents page only the node's problem verdict and
 *     a refused permission, so the two pages gave different numbers for the same agents.
 *     `onFigures` also reports `movable`.
 *   v2.5.0 -- 2026-11-26 -- For the Settings page that holds it: `onFigures` reports the agents'
 *     counts for that page's figure strip, `listId` and `listNum` make the list one numbered section,
 *     and with agents the starter is drawn after the list (it stood over it, so the page began with
 *     an offer to make more agents). With no agent the starter still comes first.
 *   v2.4.0 -- 2026-10-19 -- Inside each group the agents stand in alphabetical order of their shown name (sortAgents).
 *   v2.3.0 -- 2026-10-19 -- A row's name starts with the agent's own picture when it has set one.
 *   v2.2.0 -- 2026-10-16 -- A failed load shows the could-not-load note with Retry instead of the "no
 *     agents" empty state and its starter (QA audit F6-05, E7-04).
 *   v2.1.0 -- 2026-10-01 -- What the agents did in the last 7 days comes before their sign-in health
 *     (fleet-week.js, guided journey P4).
 *   v2.0.0 -- 2026-09-27 -- Drawn from library components and writing no class (page group G9): the
 *     standalone page is the PageFrame with its PageIntro; the move box the Attention note (its ready
 *     or blocked line Tinted green or coral, its press the Loud control); the count, the attention
 *     filter Tab and the all-fine Status in a Layout row; each state a Group heading (state, kind
 *     where both exist, the tally count) over the grey Note and a List (cut name-doors) whose rows
 *     keep the name link with the GAII tooltip and the in-place opening (Name onFollow), the
 *     connected Status and the mode tags after it, the platform, work and messages as its meta line,
 *     the move action link and the countdown Timestamp at the end, the name coral while the pointer is
 *     on the row (Row hover). css/views/fleet.css is gone.
 *   v1.15.0 -- 2026-09-26 -- A small heading over a group of fields, a card or a note is the Sub-heading (.sub-heading: small ink headline letters); the coral small capitals, the bold ink words and the coral headline letters go (a unification: Jouni's decision "Sub-heading").
 *   v1.14.0 -- 2026-09-25 -- What a press did, said where it was pressed, is the Form message (css/components/form-message.css, its error cut when refused); a place keeps only its margin, a unification: the look most tabs use.
 *   v1.13.0 -- 2026-09-25 -- What chooses what a list or a panel shows is the tab (.poster-tab, its filter and attention tones); the agent tabs take the tab's own size, a unification: Jouni's decision Tabs and filters.
 *   v1.12.0 -- 2026-09-25 -- Every quiet way on is the action link (.poster-action, its quiet tone where it sits among controls), and the one loud action is the dark block (.poster-slab, its control cut), a unification: Jouni's decisions Action link and Loud action.
 *   v1.11.0 -- 2026-09-25 -- Every small number is the Count (.poster-count tally, waiting at the limit), a unification: Jouni's decision Count.
 *   v1.10.0 -- 2026-09-25 -- Every time a thing happened or runs out is the Timestamp (.poster-time); a place keeps only its layout (a unification: Jouni's decision Timestamp).
 *   v1.9.0 -- 2026-09-25 -- Every tag is the Tag (.poster-chip), a unification: Jouni's decision Tag.
 *   v1.8.0 -- 2026-09-25 -- Every word that says a state is the Status (.poster-status fine, attention, danger), a unification: Jouni's decision Status.
 *   v1.7.0 -- 2026-09-25 -- A grey line that explains is the Hint (poster-hint, css/components/hint.css); a place keeps only its margin (a unification: the look most tabs use).
 *   2026-09-13 -- Compose the shared aside role and its documented cuts.
 *   v1.6.0 -- 2026-09-13 -- Compose state section headings from the shared B1 shape.
 *   v1.5.0 -- 2026-09-13 -- Compose the standalone page title from poster.css.
 *   v1.4.0 -- 2026-09-13 -- Compose the existing ink top rule from poster.css.
 *   v1.3.0 — 2026-09-03 — A row opens the agent. The href is an address and was never an
 *     instruction: embedded in Settings & Controls it pushed a query onto the URL the profile had
 *     already read, so the location bar changed and nothing else did. It primes the name and asks
 *     the mounted profile to open the tab, which is the road the home dashboard's card has used
 *     since June. The sheet wears the poster face rather than the classic shell (fleet.css v2).
 *   v1.2.0 — 2026-09-03 — A design review's findings, measured: the alarm sits above the starter
 *     card (at 1280x460 the first screen was an invitation to make MORE agents while eighteen were
 *     locked out); the banner is titled by what the press DOES, because "18 cannot sign in" was
 *     wrong about the six that had never connected; the unlabelled 8px dot is a word on the rows
 *     where it is true; the INTERACTIVE badge shows only when it is not the default, and the
 *     credential kind only on an account with both; the filter says what it hid.
 *   v1.1.0 — 2026-09-03 — `embedded` so Settings & Controls can hold this rather than link away to
 *     it. Rows grouped by state, so the shared sentence is said once. The migration banner is
 *     composed HERE from the numbers the node sends, in the reader's language: it used to print
 *     `next_step`, the node's English, which no Finnish or Spanish reader could read and which said
 *     "move them to their own key" — a phrase nobody uses about their own software.
 *   v1.0.0 — 2026-09-01 — Initial (Agent v2, V3).
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { hasSession, getSession, onAuthChange } from '/js/services/auth.js';
import { connect, disconnect, onUpdate, offUpdate } from '/lib/live-updates.js';
import { Spinner } from '/components/Spinner.js';
import { EmptyState } from '/components/EmptyState.js';
import { PageFrame } from '/components/PageFrame.js';
import { PageIntro } from '/components/PageIntro.js';
import { PageSection } from '/components/PageSection.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Tinted } from '/components/Figure.js';
import { Tab } from '/components/Tabs.js';
import { Row as Line, Stack, Space } from '/components/Layout.js';
import { List, Row, Name, Doors, Group } from '/components/List.js';
import { AgentAvatar, avatarOf } from '/components/AgentAvatar.js';
import { swallowed } from '/js/swallowed.js';
import { useLoadState, LoadFailed } from '/js/load-state.js';
import { sortAgents, agentNeedsAttention } from '/js/services/agents.js';
import { FoldSection } from '/components/FoldSection.js';
import { WeekBlock } from './fleet-week.js';

// Which agents need a look is one rule, agentNeedsAttention (js/services/agents.js), which the Agents
// page counts with too: a sign-in that cannot work, the node's problem verdict, or a refused permission.

/**
 * Open one agent's card, from a row.
 *
 * THE HREF ALONE DID NOTHING WHEN THIS IS EMBEDDED. Every row pointed at
 * `/v1/profile?tab=agents&agent=<name>`, which is the right ADDRESS and the wrong instruction:
 * inside Settings & Controls the person is already on `/v1/profile`, the SPA pushes the new query
 * and stops, and the profile reads `?tab=` once on mount (`useEffect(..., [])` in views/profile.js).
 * So the location bar changed and the page did not, sixty-eight times.
 *
 * The in-app way in already existed and is what the home dashboard's Agents card uses: prime the
 * name in sessionStorage, then ask the mounted profile to open the tab. agents-tab.js reads both
 * on mount, expands that agent and scrolls it into view.
 *
 * The link keeps its `href` so it is still an address — middle-click, open-in-new-tab and the
 * standalone /v1/fleet page all need a real one, and on that page nothing is listening for the
 * event, so the navigation is the correct behaviour rather than a fallback.
 */
function openAgent(e, name, embedded, onOpenAgent) {
  if (!embedded) return;                                  // standalone page: let the link navigate
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;   // a new tab is not our call
  e.preventDefault();
  if (onOpenAgent) { onOpenAgent(name); return; }         // the Agents page opens its own agent view
  try { sessionStorage.setItem('aimeat.agents.open', name); } catch (err) { swallowed('fleet: prime agent', err); }
  window.dispatchEvent(new CustomEvent('aimeat-open-tab', { detail: { tabId: 'agents' } }));
}

/* The 8x8 grey dot that used to sit after every name is gone. Unlabelled, the same grey on all 19
   rows including the healthy one, and its meaning was in a `title` — so it said nothing at all on a
   phone, where there is no hover. A design review read it as a bullet or a rendering artefact.
   "Connected right now" is worth saying, so it is said, as a word, on the rows where it is true. */

/** The order the groups read in: what needs doing first, what is fine last. */
const STATE_ORDER = ['dead', 'unreadable', 'never', 'expiring', 'ok', 'unknown'];

/** Which group a row belongs to. One spelling, because the grouping below and the "where was this
 *  pressed" lookup have to agree or an outcome renders under a heading it is not about. */
function groupKeyOf(a) {
  const kind = a?.credential?.kind === 'key-and-card' ? 'key-and-card' : 'device-token';
  return `${a?.credential?.state || 'unknown'}-${kind}`;
}

/**
 * The sentence for a whole group, in the plural.
 *
 * A group is keyed on STATE AND KIND because those two decide which sentence applies, and nothing
 * else does: a `dead` device-token agent and a `dead` key-and-card agent are in the same state for
 * different reasons and need different words. Building the group's line from one row's own sentence was
 * wrong twice over — it said "Its sign-in has run out" above twelve of them, and it would have
 * described a whole group by whichever kind happened to sort first.
 *
 * What it deliberately leaves out is the number of days, because that is the one thing that DOES
 * differ inside a group. It goes on the row.
 */
function groupNote(state, kind) {
  const key = kind === 'key-and-card'
    ? { never: 'keyNever', dead: 'keyDead', unreadable: 'keyUnreadable' }[state] ?? 'keyOk'
    : state;
  return t(`fleet.group.${key}`);
}

/** The part of a row that is NOT true of its neighbours. Empty when the group's sentence said it
 *  all, which is every state except the two that count down. */
function rowDetail(c) {
  if (!c || c.kind === 'key-and-card') return '';
  if (c.state !== 'ok' && c.state !== 'expiring') return '';
  const n = c.days_left;
  if (n === 0) return t('fleet.daysToday');
  if (n === 1) return t('fleet.daysOne');
  return t('fleet.days').replace('{n}', String(n));
}

/** The row's small line: where the agent runs, its open work and its messages, the ones it has. */
function metaLine(a) {
  const parts = [
    a.platform || '',
    a.stats?.tasks?.active > 0 ? t('fleet.openWork').replace('{n}', String(a.stats.tasks.active)) : '',
    a.stats?.messages?.total > 0
      ? (a.stats.messages.total === 1 ? t('fleet.messagesOne') : t('fleet.messages').replace('{n}', String(a.stats.messages.total)))
      : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

/**
 * What can be done about the agents that cannot sign in.
 *
 * IT USED TO PRINT THE NODE'S ENGLISH. `next_step` is written for a reader with no locale file —
 * an agent over MCP, a log line — and a browser printed it verbatim, so a Finnish reader got
 * English and everyone got "move them to their own key". Nobody says "own key" about their own
 * software. The node still decides the numbers; the sentence is composed here, from those numbers,
 * in the language the reader chose.
 *
 * Four things a person needs, in the order they need them: what is wrong, what the button does,
 * what it needs to work, and what it costs the agent. The last one is the one that stops a person
 * hesitating, so it is not left to be inferred.
 */
function MigrateFold({ migration, migrating, outcome, onPress, id, num, open, onToggle }) {
  const n = (migration.would_move ?? []).length;
  const ready = (migration.daemons ?? []).length > 0;
  const plural = (one, many) => (n === 1 ? t(one) : t(many).replace('{n}', String(n)));
  // One closed row under the list: what the press does as its title, and as its state whether the
  // connector it needs is running. Open, the explanation and the button (usability round 3).
  return html`
    <${FoldSection} id=${id} num=${num} title=${plural('fleet.migrate.headOne', 'fleet.migrate.head')}
      sub=${ready ? t('fleet.migrate.subReady') : t('fleet.migrate.subNoConnector')} open=${open} onToggle=${onToggle}>
        <${Stack} gap="small">
          ${/* TITLED BY WHAT THE PRESS DOES, not by a diagnosis. It used to read "18 of your agents
                cannot sign in", and then the list below it showed a group of 12 called "Cannot sign
                in" and a group of 6 called "Never connected" — so the heading was wrong about a third
                of its own number, and a reader was left reconciling 18, 12, 6 and 19. The two reasons
                are the groups' to tell; this box is about the one press that fixes both. */''}
          <${Note} kind="lead">${plural('fleet.migrate.whatOne', 'fleet.migrate.what')}<//>
          <${Note}>${t('fleet.migrate.keeps')}<//>
          ${/* Directly above the button, because it is the answer to "why can I not press this".
                Not the grey of the lines above it: the one line whose answer changes what the
                person does next, green when it can go, coral when it cannot. */''}
          <${Note} kind="lead">
            <${Tinted} strong tone=${ready ? 'fine' : 'notice'}>${ready ? t('fleet.migrate.ready') : t('fleet.migrate.needConnector')}<//>
          <//>
          <${Actions}>
            <${Loud} control disabled=${migrating || !ready} onClick=${onPress}>
              ${migrating ? t('fleet.migrate.working') : plural('fleet.migrate.actionOne', 'fleet.migrate.action')}
            <//>
          <//>
          ${outcome && html`<${Note} kind="message" error=${!outcome.ok}>${outcome.text}<//>`}
        <//>
    <//>
  `;
}

/**
 * `embedded` is how one implementation serves both addresses. The standalone page owns the browser
 * tab, so it carries an h1; inside Settings & Controls the section header is already on screen and
 * a second heading of the same words is the thing a reader has to work out is not a mistake.
 * @param {{ embedded?: boolean, starter?: any,
 *   onFigures?: ((f: { agents: number, problems: number, connected: number, doneWeek: number, movable: number }) => void) | null,
 *   listId?: string, listNum?: string, signinNum?: string, onOpenAgent?: (name: string) => void }} [props]
 * `onOpenAgent` (embedded): the page that holds the fleet opens the agent itself, not the Settings tab.
 */
export default function FleetView({ embedded = false, starter = null, onFigures = null, listId, listNum, signinNum, onOpenAgent } = {}) {
  const [agents, setAgents] = useState(null);
  const [migration, setMigration] = useState(null);
  // The row that offers a new sign-in is closed until the person opens it (usability round 3).
  const [signinOpen, setSigninOpen] = useState(false);
  // The page that holds the fleet draws its figures from the agents this view loaded (how many
  // there are, how many need a look, how many are connected now, what they finished this week, how
  // many could get a new sign-in), so it is told them and asks the node nothing of its own.
  useEffect(() => {
    if (!onFigures || !agents) return;
    onFigures({
      agents: agents.length,
      problems: agents.filter(agentNeedsAttention).length,
      connected: agents.filter(a => a.credential?.connected).length,
      doneWeek: agents.reduce((n, a) => n + (a.stats?.tasks?.doneWeek ?? 0), 0),
      movable: (migration?.would_move ?? []).length,
    });
  }, [agents, migration, onFigures]);
  const fleetLoad = useLoadState();
  const [signedIn, setSignedIn] = useState(hasSession());
  const [onlyProblems, setOnlyProblems] = useState(false);
  // WHICH press is running, not WHETHER one is. A single boolean was read by all eighteen row
  // buttons at once, so pressing one turned every one of them into "Working…" — and a person who
  // pressed the button on web-researcher watched the whole list change and could not tell what they
  // had just done. `'*'` is the banner's press; anything else is that agent's name.
  const [migrating, setMigrating] = useState(null);
  const [outcome, setOutcome] = useState(null);
  // The answer to a ROW's press, on that row. The banner's outcome line is 1000px above the button
  // that was pressed, so the result of a per-row press landed off-screen and the row simply went
  // back to how it looked — which reads as nothing having happened.
  const [rowOutcome, setRowOutcome] = useState(null);

  // The response also carries `credential_summary`, the same counts as one object. This page has the
  // rows in hand and has to filter them anyway, so it counts them itself; the summary is for a
  // reader that wants the number without the list.
  async function load() {
    try {
      const resp = await apiGet('/v1/agents?include=stats,credentials');
      setAgents(sortAgents(resp?.data?.agents ?? []));
      fleetLoad.ok();
    } catch (err) {
      // Never an empty list: "no agents" with the starter over a fleet that only failed to load.
      // The list stays as it was; the first load shows the could-not-load note.
      swallowed('fleet: load', err);
      fleetLoad.fail(err);
    }
    // What could be done about the ones that cannot sign in. Read separately because it is a
    // DECISION rather than a listing: the node answers which agents would move, whether a
    // connector is there to move them, and the sentence to show if it is not.
    try {
      const resp = await apiGet('/v1/agents/v2/migrate');
      setMigration(resp?.data ?? null);
    } catch (err) { swallowed('fleet: migration preview', err); setMigration(null); }
  }

  /**
   * One press for the whole stuck fleet.
   *
   * No confirmation dialog: the agents keep their name, their identity and everything filed against
   * them, and a failure leaves each one exactly as it was. A dialog in front of a reversible,
   * non-destructive action is a step that teaches people to click through steps.
   *
   * THE OUTCOME STAYS ON THE PAGE rather than in a toast. This is a standalone view with no toast
   * host of its own, and more to the point the answer is a state — which agents moved, which did
   * not — and a state belongs where the person is already looking rather than in something that
   * disappears while they read the list it changed.
   */
  /**
   * `only` names ONE agent; without it the whole stuck fleet moves.
   *
   * The route has taken `{ agents: [...] }` since it was written and this page never sent it, so
   * the only control on screen was "move all eighteen" — and a person who wanted one agent moved
   * had no button at all. Asked for by name on 2026-09-03, hunted for on the page, not there.
   */
  async function migrate(only) {
    if (migrating) return;
    // Which GROUP the press happened in, captured BEFORE the list reloads: a successful move
    // takes the agent out of this group, and the answer has to stay where the person pressed.
    const onlyGroup = only ? groupKeyOf(agents.find(a => a.name === only)) : null;
    setMigrating(only ?? '*');
    // The answer goes where the press was. A row's press answers on its row; the banner's answers
    // under the banner.
    const say = only
      ? (ok, text) => { setRowOutcome({ name: only, group: onlyGroup, ok, text }); }
      : (ok, text) => { setOutcome({ ok, text }); };
    if (only) setRowOutcome(null); else setOutcome(null);
    try {
      // ONE AGENT, OR THE WHOLE FLEET, AND THEY ARE DIFFERENT PRESSES. A row's press names one
      // agent and is one call. The banner's press is however many the account has, and the node
      // caps what one CALL may move — which is right for an API caller and wrong for a person
      // looking at their own list: on an account with 51 movable agents the banner used to answer
      // TOO_MANY and do nothing while the row button worked fifty-one times. So the banner keeps
      // pressing while the node says there is a next batch, and shows how far it has got.
      let moved = 0;
      let stuck = 0;
      let guard = 0;
      for (;;) {
        const resp = await apiPost('/v1/agents/v2/migrate', only ? { agents: [only] } : {});
        moved += (resp?.data?.moved ?? []).length;
        stuck = (resp?.data?.still_stuck ?? []).length;
        const left = only ? 0 : (resp?.data?.next_batch ?? 0);
        // A batch that moved NOTHING would loop for ever: the same agents come back movable and the
        // node offers the same next_batch. Stop on no progress and let the outcome say so.
        if (left <= 0 || (resp?.data?.moved ?? []).length === 0) break;
        say(true, t('fleet.migrate.working') + ` ${moved}/${moved + left}`);
        if (++guard > 200) break;   // 200 batches at the default cap is 10 000 agents
      }
      // ONE AGENT IS NOT A TALLY. "1 moved, 0 stuck" about a single agent a person named is a
      // report on a batch of one, and the person has to do arithmetic to learn whether the thing
      // they pressed worked. It says which of the two happened, in a sentence.
      if (only) say(moved > 0, moved > 0 ? t('fleet.migrate.rowDone') : t('fleet.migrate.rowStuck'));
      else say(true, stuck === 0
        ? t('fleet.migrate.doneAll')
        : t('fleet.migrate.donePartial').replace('{n}', String(moved)).replace('{stuck}', String(stuck)));
    } catch (err) {
      swallowed('fleet: migrate', err);
      // THE NODE'S REFUSALS ARE ACTIONABLE AND WERE BEING THROWN AWAY. A 502 here means the
      // connector refused, and nothing changed, or that it has not finished yet and may still do so in
      // the next minutes. A person needs to know which before deciding whether to press again. The
      // generic "it failed" told them none of that.
      const code = err?.code;
      const key = code === 'ENROL_REFUSED' ? 'fleet.migrate.refused'
        : code === 'ENROL_FAILED' ? 'fleet.migrate.connectorFailed'
          : code === 'NO_DAEMON' ? 'fleet.migrate.needConnector'
            : code === 'NOTHING_TO_MIGRATE' ? 'fleet.migrate.rowNotNeeded'
              : 'fleet.migrate.failed';
      // NOTHING_TO_MIGRATE is not a failure to the person: the agent is already fine. It reads as
      // one only because it arrives as a non-2xx, and colouring it red would send somebody hunting
      // for a fault that is a thing already done.
      say(code === 'NOTHING_TO_MIGRATE', t(key));
    } finally {
      setMigrating(null);
      await loadRef.current();
    }
  }

  // load() is redeclared every render; the ref is what the mounted-once effects below call.
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => { if (hasSession()) loadRef.current(); else setAgents([]); }, []);

  // Signing out has to empty this page. Nothing else navigates away from it, so without this the
  // account's whole agent list stays on screen after Logout, which reads as still being signed in.
  useEffect(() => onAuthChange((s) => {
    setSignedIn(!!s);
    if (s) loadRef.current(); else setAgents([]);
  }), []);

  // The fleet changes when an agent connects, enrols or is created, and all of those ride the
  // 'agents' domain: an event naming other domains is ignored, so memory traffic does not repaint
  // rows somebody is reading.
  //
  // This page is NOT a profile tab, and profile.js is what normally bridges SSE to the
  // `aimeat-live-update` event those tabs listen for. It is not mounted here, so the listener alone
  // would never fire once: this opens its own connection and dispatches, the same way agent-solo.js
  // does for a popped-out agent card.
  const owner = getSession()?.owner;
  useEffect(() => {
    const handler = (e) => {
      const d = e.detail?.domains;
      if (d && !d.has('agents')) return;
      loadRef.current();
    };
    window.addEventListener('aimeat-live-update', handler);
    if (!owner) return () => window.removeEventListener('aimeat-live-update', handler);
    const notify = (domains) => window.dispatchEvent(new CustomEvent('aimeat-live-update', { detail: { domains } }));
    connect(() => getSession()?.jwt);
    onUpdate(notify);
    return () => {
      window.removeEventListener('aimeat-live-update', handler);
      offUpdate(notify);
      disconnect();
    };
    // Keyed on the owner id rather than the session object, which is a fresh object every render
    // and would tear the SSE connection down and back up each time.
  }, [owner]);

  // The standalone page owns the browser tab: the page frame, its headline and the line under it.
  // Embedded, the Settings section head is already on screen, so the fleet is only its parts.
  const frame = (body) => (embedded
    ? html`<${Stack} gap="none">${body}<//>`
    : html`<${PageFrame}><${PageIntro} title=${t('fleet.title')} sub=${t('fleet.desc')} />${body}<//>`);

  if (!signedIn) {
    return frame(html`<${EmptyState} title=${t('fleet.signedOut')} text=${t('fleet.signedOutText')} />`);
  }
  if (!agents) return frame(fleetLoad.failed ? html`<${LoadFailed} onRetry=${load} />` : html`<${Spinner} text=${t('fleet.loading')} />`);

  const problems = agents.filter(agentNeedsAttention);
  const shown = onlyProblems ? problems : agents;

  // WHICH ROWS GET A MOVE BUTTON, answered by the node rather than re-derived here. `would_move` is
  // what POST would actually act on; a second opinion computed from the state word would eventually
  // disagree with it, and the row that disagrees is the one offering a button that refuses.
  const movable = new Set((migration?.would_move ?? []).map(m => m.name));
  const connectorReady = (migration?.daemons ?? []).length > 0;

  // Grouped by the state they are in, because the state is what the sentence is about. A group of
  // one still gets a header: a lone row with its sentence above it reads the same as the others,
  // and a list whose shape changes with its length is harder to scan than one that does not.
  // "Stored sign-in" was on all three group headings, so it separated nothing and cost a reader a
  // phrase they have never met. It appears only on an account that actually has both families.
  const kindsPresent = new Set(shown.map(a => (a.credential?.kind === 'key-and-card' ? 'key-and-card' : 'device-token')));
  const showKind = kindsPresent.size > 1;

  const groups = [];
  for (const state of STATE_ORDER) {
    for (const kind of ['device-token', 'key-and-card']) {
      // groupKeyOf is the one spelling of this: the outcome lookup asks the same question, and two
      // spellings would eventually disagree and render an answer under a heading it is not about.
      const rows = shown.filter(a => groupKeyOf(a) === `${state}-${kind}`);
      if (rows.length > 0) groups.push({ state, kind, rows });
    }
  }

  // The agents as one numbered section when the page that holds the fleet numbers its sections
  // (`listNum`, the Settings page); standing alone the list has no headline of its own.
  const listed = (body) => (listNum
    ? html`<${PageSection} id=${listId} num=${listNum} title=${t('profile.tabs.agents')} count=${agents.length}>${body}<//>`
    : body);

  return frame(html`
      ${agents.length === 0
        ? html`${starter}<${EmptyState} title=${t('fleet.emptyTitle')} text=${t('fleet.emptyText')} />`
        : html`
          ${/* THE LIST COMES FIRST, then the offer of a new sign-in as one closed row under it
                (usability round 3: the banner above the list put the list at 870px). The groups in
                the list already say which agents cannot sign in; the row says what one press does
                about it and whether the connector it needs runs. The starter still comes after. */''}
          ${!(migration && (migration.would_move ?? []).length > 0) && outcome && html`
            <${Space} below="large"><${Note} kind="message" error=${!outcome.ok}>${outcome.text}<//><//>
          `}

          ${listed(html`
          ${/* What the agents did this week, over their sign-in health: the work is why they exist. */''}
          <${Space} below="large"><${WeekBlock} agents=${agents} /><//>
          <${Line} wrap gap="medium" below="large">
            <${Mark} kind="count" tone="tally">${agents.length === 1
              ? t('fleet.countAgentsOne')
              : t('fleet.countAgents').replace('{n}', String(agents.length))}<//>
            ${problems.length > 0
              ? html`<${Tab} tone="filter" attention on=${onlyProblems} pressed=${onlyProblems}
                       onClick=${() => setOnlyProblems(!onlyProblems)}>
                       ${problems.length === 1
                         ? t('fleet.needAttentionOne')
                         : t('fleet.needAttention').replace('{n}', String(problems.length))}
                     <//>`
              : html`<${Mark} kind="status" tone="fine">${t('fleet.allFine')}<//>`}
            ${/* PRESSING THE FILTER LOOKED LIKE IT DID NOTHING. On this account it hides one healthy
                  agent, 1300px down, so the visible list was byte-identical before and after and a
                  person concluded the control was broken. It says what it took away. */''}
            ${onlyProblems && html`
              <${Mark} kind="count" tone="tally">${agents.length - problems.length === 1
                ? t('fleet.hiddenOne')
                : t('fleet.hidden').replace('{n}', String(agents.length - problems.length))}<//>
              <${Action} onClick=${() => setOnlyProblems(false)}>${t('fleet.showAll')}<//>
            `}
          <//>

          ${groups.map(g => html`
            <${Space} key=${`${g.state}-${g.kind}`} below="section">
              ${/* The sentence, once. Every row under this header is in the same state AND of the
                    same credential kind, so the sentence is true of all of them — it would
                    otherwise be repeated verbatim, fifty-two times on this developer's account.
                    The heading is the group heading (Jouni's "Group heading"): the state, the
                    credential kind where an account has both, and the count as the tally. */''}
              <${Group}
                title=${showKind
                  ? `${t(`fleet.state.${g.state}`)} · ${g.kind === 'key-and-card' ? t('fleet.kindKey') : t('fleet.kindToken')}`
                  : t(`fleet.state.${g.state}`)}
                count=${g.rows.length === 1
                  ? t('fleet.groupCountOne')
                  : t('fleet.groupCount').replace('{n}', String(g.rows.length))} />
              <${Note}>${groupNote(g.state, g.kind)}<//>
              <${List} cols="name-doors">
                ${g.rows.map(a => html`
                  <${Row} key=${a.gaii} hover>
                    ${/* The GAII lives here, on the name it belongs to. As a column it was the
                          agent's name followed by an owner and node identical on all 68 rows. */''}
                    ${/* INTERACTIVE was on 16 of 19 rows: a badge on almost every row separates
                          nothing and just puts a second grey block after every name. It is the
                          default, so only a departure from it is worth a badge. */''}
                    <${Name} title=${a.gaii}
                      before=${avatarOf(a) ? html`<${AgentAvatar} agent=${a} size="small" />` : undefined}
                      href=${onOpenAgent ? `/v1/home?agents=1&a=${encodeURIComponent(a.name)}` : `/v1/profile?tab=agents&agent=${encodeURIComponent(a.name)}`}
                      onFollow=${(e) => openAgent(e, a.name, embedded, onOpenAgent)}
                      after=${html`
                        ${a.credential?.connected && html`<${Mark} kind="status" tone="fine">${t('fleet.connectedNow')}<//>`}
                        ${a.mode && a.mode !== 'interactive' && html`<${Mark}>${t(`profile.agents.mode.${a.mode}`)}<//>`}
                        ${a.run_mode && html`<${Mark}>${t(`profile.agents.runMode.${a.run_mode}`)}<//>`}`}
                      meta=${metaLine(a)}>
                      ${a.display_name || a.name}
                    <//>
                    <${Doors}>
                      ${/* MOVE THIS ONE. The banner above moves everything at once, which is right
                            when a person wants the fleet fixed and useless when they want one agent
                            fixed — and one agent is what a person wants while they are testing, or
                            watching a particular daemon, or unwilling to touch seventeen others.
                            Only on the rows it can act on: a row this button would refuse must not
                            carry it, and `movable` is the node's own answer, not a guess from the
                            state word. Sits at the end of the row so the name still leads. */''}
                      ${/* ONLY THE PRESSED BUTTON SAYS "WORKING". `migrating` names the agent, not
                            a boolean: as a boolean every one of the eighteen buttons read it, so
                            pressing one changed all of them and a person could not tell which press
                            was theirs. The rest go disabled, which is true — one move at a time —
                            and says so without claiming to be busy. */''}
                      ${movable.has(a.name) && html`
                        <${Action}
                                disabled=${!!migrating || !connectorReady}
                                title=${connectorReady ? '' : t('fleet.migrate.needConnector')}
                                onClick=${() => migrate(a.name)}>
                          ${migrating === a.name ? t('fleet.migrate.working') : t('fleet.migrate.actionRow')}
                        <//>
                      `}
                      ${/* The credential kind moved to the group header: it is now part of what
                            DEFINES the group, so a badge repeating it on every row said nothing.
                            What is left here is the countdown, which differs row to row. */''}
                      ${rowDetail(a.credential) && html`<${Mark} kind="time">${rowDetail(a.credential)}<//>`}
                    <//>
                    ${/* WHAT THE PRESS DID, ON THE ROW IT WAS PRESSED ON. It went to the banner's
                          outcome line, which on this account sits a thousand pixels above the
                          button — so a person pressed, watched every button flicker, and got their
                          answer somewhere they were not looking. The row's own comment about the
                          banner said this already: a state belongs where the person is reading. */''}
                  <//>
                `)}
              <//>
              ${/* THE ANSWER STAYS WHERE THE PRESS WAS, which is the GROUP and not the row. On the
                    row it travelled with the row: a successful move takes the agent out of "cannot
                    sign in" and into the healthy group hundreds of pixels down, so the confirmation
                    left the screen at the moment it was earned and the person watched a row vanish
                    with nothing said. Measured against a live connector on 2026-09-03. It names the
                    agent, because the row it is about may no longer be above it. */''}
              ${rowOutcome?.group === `${g.state}-${g.kind}` && html`
                <${Space} above="small">
                  <${Note} kind="message" error=${!rowOutcome.ok}>
                    <strong>${rowOutcome.name}</strong> ${rowOutcome.text}
                  <//>
                <//>
              `}
            <//>
          `)}
          `)}
          ${migration && (migration.would_move ?? []).length > 0 && html`
            ${/* `() => migrate()` AND NOT `migrate`. The fold hands its button's onClick straight
                  to this prop, so passing the function itself makes the click EVENT the first
                  argument — and the first argument is now `only`, the agent to move. A MouseEvent
                  is truthy, so the call became `{ agents: [<MouseEvent>] }`; the route drops
                  non-strings and is left with an empty list, which reads as "move these named
                  agents, of which there are none" and answers NOTHING_TO_MIGRATE. The bulk button
                  therefore did nothing, on a page that had just said sixteen agents would move.
                  Harmless until `migrate` grew a parameter on 2026-09-03, which is what makes it
                  worth a comment rather than a silent fix: the next parameter added here brings it
                  straight back. Found by the refusal log added the same day — `named: []` was the
                  whole diagnosis, in one line. */''}
            <${MigrateFold} id="fleet-signin" num=${signinNum} open=${signinOpen} onToggle=${() => setSigninOpen(v => !v)}
              migration=${migration} migrating=${migrating} outcome=${outcome} onPress=${() => migrate()} />
          `}
          ${/* THE STARTER COMES AFTER THE AGENTS A PERSON HAS. It stood over the list, so a page
                opened to see how nineteen agents are doing began with an offer to make two more.
                With no agent it is the first thing on the page (above), which is where a person
                with none needs it. */''}
          ${starter}
        `}
  `);
}
