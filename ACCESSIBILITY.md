# Accessibility

This page says what we aim for, where AIMEAT works today, what does not work well yet, and how to
tell us about a barrier. It describes this repository and the demo node at aimeat.io.

## Our commitment

**Our goal is WCAG 2.2 level AA.** It is a goal. We do not claim that AIMEAT conforms to it today,
and no outside audit has been made. The list of known limitations below says where we are.

What we do today:

- **Contrast.** Text needs a contrast of 4.5:1 with its background, and large text and controls
  3:1, in the light and in the dark theme. A machine checks every look of the app kit in both modes
  (`pnpm check:atelier`, part of the gate) and the theme palettes (`pnpm check:theme`, run by hand).
- **A browser check before a page change is accepted.** It measures contrast, text size (nothing
  under 11 px), the size of controls at phone width (nothing under 40 px), page width, and
  animations under the reduced motion setting. See
  [the frontend verification skill](.claude/skills/aimeat-frontend-verify/SKILL.md).
- **An accessibility sweep of every page.** `pnpm a11y:sweep` opens every page of a node in Chromium,
  signed out and signed in, and checks it with axe-core against the WCAG 2.2 A and AA rules. It also
  checks that the first Tab stop is a "Skip to content" link, that the page has one main region and
  one top-level heading, and that it says its language. It runs when someone starts it. It is not
  part of the checks that run on every change.
- **Keyboard.** Every page of the web app starts with a "Skip to content" link. The sign-in box
  takes the keyboard focus when it opens, keeps it inside until it closes, and then gives it back.
- **The app kit does the wiring.** ATELIER, the kit that apps on a node are built from, gives form
  fields their labels and hints, writes errors in words, moves focus to the first problem, and
  gives tables real table structure. It follows the reduced motion setting of the operating system
  and has its own switch for less motion.
- **Languages.** The node's pages are in English, Finnish and Spanish, and each page says which
  language it is in.

### What this covers

| Part | Where |
|---|---|
| The node's web pages | [aimeat/public/](aimeat/public/), [aimeat/src/static/](aimeat/src/static/) |
| The app kits and the libraries the node serves to apps | [aimeat/src/static/sdk-libs/](aimeat/src/static/sdk-libs/), [aimeat/public/cortex-bundled/](aimeat/public/cortex-bundled/) |
| The pages of the example packages | [packages/](packages/) |
| The desktop app | [aimeat-desktop/](aimeat-desktop/) |
| The documentation | [docs/](docs/) |
| The demo node | aimeat.io |

An app that a person builds and publishes on a node belongs to that person, and they are
responsible for its accessibility. Report a barrier in such an app to its owner. When the barrier
comes from a part of the kit, report it here.

## Supported environments

| Environment | What we know |
|---|---|
| Chrome, Edge and other Chromium browsers, current versions | The automated browser tests run in Chromium. |
| Safari 15.6 and later on macOS | Tested by hand. The defects found on Safari 15 were fixed in December 2026. The web pages are built for Safari 15 and later. |
| Safari on iPhone and iPad | `pnpm safari:sweep` opens every page in Safari's engine (WebKit) at Mac, iPhone and iPad size and compares it with Chromium. The iPad was also tested by hand. |
| Firefox | Not tested yet. |
| The desktop app on Windows, macOS 11 and later, and Linux (deb and AppImage) | It is built for each of the three on every change to it. |
| Screen readers, voice control, switch access | Not tested. |

## Known limitations

On 2026-12-20 we checked the node's pages with a keyboard by hand, and with `pnpm a11y:sweep` on a
test node: 149 pages in Chromium, signed out and signed in as the node's operator. These are the
barriers we found, and the gaps in how we check:

1. **Many pages have no top-level heading.** The sweep found 62 such pages, among them Home, Chat
   and the operator's pages. Each operator page has the same browser title, "AIMEAT".
2. **The pages outside the web app have no "Skip to content" link.** This applies to the Connect
   page, the API reference at `/v1/docs` and the external chat page.
3. **Some controls are smaller than 24 by 24 pixels.** This applies to the dot in the account button
   at the top right of every signed-in page, and to the group buttons of the operator's menu.
4. **Some items of the Settings & Controls menu hold a control inside another control.** A screen
   reader can announce them wrongly.
5. **Some text has too little contrast.** This applies to the language links and the address line
   of the Connect page, faded rows in some lists, some quiet lines, and the operator's Themes page
   and design lab.
6. **Smaller items the sweep found:** some links inside text differ from the text by colour only;
   on a few buttons the name a screen reader hears differs from the visible words; the frames of the
   operator's design lab have no titles; one field on the Themes page has no label; two pages
   (How an app gets built, AI transparency) have a scrolling box that the keyboard cannot reach.
7. **The API reference at `/v1/docs`** comes from a third-party library. Its schema buttons do not
   show keyboard focus, and its server choice has no name.
8. **At 320 px width** (the width that 400 % zoom gives on a laptop), three parts of the Messages
   page go past the right edge.
9. **The accessibility checks do not run on every change.** A machine checks contrast on every
   change. The sweep runs when someone starts it, and no test with a screen reader has been made.
10. **The desktop app and the documentation have no accessibility check.** The desktop app is in
    English and Finnish only.
11. **Apps built with the kit are not checked as a whole.** The kit gives accessible parts, but
    nothing checks a finished app except the contrast of its look.

## Report a barrier

Open an issue with the
[accessibility barrier form](https://github.com/miikkij/aimeat-protocol/issues/new?template=accessibility.yml),
or choose it from [the list of issue forms](https://github.com/miikkij/aimeat-protocol/issues/new/choose).
Tell us:

- the page or the screen, with its address when it has one,
- what you tried to do and what stopped you,
- your browser, your operating system, and any assistive technology you use (for example a screen
  reader, zoom, voice control or a switch).

We answer as soon as possible.

A barrier that is also a security problem goes through the [security policy](.github/SECURITY.md),
not an issue. To fix a barrier yourself, see [CONTRIBUTING.md](CONTRIBUTING.md).
