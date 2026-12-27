/**
 * @file atelier/shell-help.js
 * @description How the app shell joins the pieces that explain an app: the introduction, the tour, the
 *   guide, what is new and feedback. An app that gives `introduction`, `news` or `helpMenu: true` gets
 *   ONE Help button in the bar (help-menu.js); any other app keeps the tour's and the guide's own
 *   buttons as before.
 * @structure shellHelp(spec, around) → { buttons, ready, signIn, tour, destroy }
 * @usage  const help = shellHelp(spec, { booted, signIn, root }); el('header', …, [brand, ...help.buttons, …]);
 * @version-history
 *   v0.85.0 — 2026-12-27 — Initial; the tour's and the guide's buttons moved here out of shell.js.
 */
import { el, setMotion } from './dom.js';
import { motionLabel, motionIsLess } from './shell-motion.js';
import { tour, hasTourBlock } from './tour.js';
import { helpMenu } from './help-menu.js';
import { introduction, introductionWord } from './introduction.js';

/** How long after the first screen an invitation waits, so it does not land on a moving page. */
const INVITE_MS = 700;
/** The lines of the bar's less-motion switch (shell-motion.js). */
const MOTION_LINES = 'M4 7h15M4 12h11M4 17h7';

/**
 * @param {any} spec the shell's own spec
 * @param {{ booted: () => boolean, signIn: () => void, root: () => Element|null }} around
 */
export function shellHelp(spec, around) {
  // The app's tour (tour.js): the one the app hands over, else the one its page declares in
  // #aimeat-tour, so writing that block is all an app does to have the button and the invitation.
  // `tour: false` is the way out.
  const appTour = spec.tour === false ? null
    : (spec.tour && typeof spec.tour.button === 'function' ? spec.tour : (hasTourBlock() ? tour() : null));
  const guide = spec.help && typeof spec.help.button === 'function' ? spec.help : null;
  const gathers = !!(spec.introduction || spec.news || spec.helpMenu);
  const hasTour = !!appTour && (typeof appTour.list !== 'function' || appTour.list().length > 0);

  const about = !spec.introduction ? null
    : (typeof spec.introduction.open === 'function' ? spec.introduction : introduction(spec.introduction));
  if (about && typeof about.attach === 'function') {
    about.attach({ tour: hasTour ? appTour : null, ready: around.booted, signIn: around.signIn, get from() { return around.root(); } });
  }
  const gathered = !gathers ? null : helpMenu(Object.assign({}, typeof spec.helpMenu === 'object' ? spec.helpMenu : {}, {
    introduction: about, tour: hasTour ? appTour : null, guide: guide, news: spec.news, ready: around.booted,
    // On a phone the app's name needs the room of the less-motion switch, so the switch is an entry here.
    narrowItems: [{ id: 'motion', get label() { return motionLabel(); }, get icon() { return motionIsLess() ? 'check' : MOTION_LINES; },
      run: function () { setMotion(motionIsLess() ? 'auto' : 'less'); } }],
  }));
  const repaint = function () { if (gathered) gathered.set({}); };
  window.addEventListener('ak-motion', repaint);
  // The guide's own button stands before the motion switch, the tour's before the guide's.
  const tourBtn = appTour && !gathered ? appTour.button() : null;
  /** @type {Array<HTMLElement|null>} */
  const buttons = gathered ? [gathered.button()] : [tourBtn, guide ? guide.button() : null];

  let invited = false;
  return {
    buttons: buttons,
    /** The app's tour, for the shell's handle. */
    tour: appTour,
    introduction: about,
    menu: gathered,
    /** The app has drawn its first screen: the menu learns it, and a first visit gets its card. */
    ready: function () {
      if (gathered) gathered.refresh();
      if (invited) return;
      invited = true;
      setTimeout(function () {
        // One of the two, never both: the card has the tour's own button on it.
        if (about && about.welcome && about.welcome()) return;
        if (appTour) appTour.invite();
      }, INVITE_MS);
    },
    /** The person left: what only a started app has goes from the menu. */
    gone: function () { if (gathered) gathered.set({}); },
    /** The button of the sign-in card that opens the introduction, or null. */
    signInButton: function () {
      return about ? el('button', { type: 'button', class: 'ak-btn', on: { click: function () { about.open(); } } }, introductionWord('read')) : null;
    },
    destroy: function () {
      window.removeEventListener('ak-motion', repaint);
      if (gathered) gathered.destroy();
      if (about && about !== spec.introduction) about.destroy();
      // A tour the shell made is the shell's to end; one the app handed over stays the app's.
      if (appTour && appTour !== spec.tour && typeof appTour.destroy === 'function') appTour.destroy();
      else if (tourBtn) tourBtn.remove();
    },
  };
}
