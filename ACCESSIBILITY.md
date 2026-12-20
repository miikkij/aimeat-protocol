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

We checked the node's main pages with a keyboard in Chromium on 2026-12-20: 22 pages, signed out
and signed in. On those pages every control had a name, every image had a text alternative, and
keyboard focus was visible. These are the barriers we found, and the gaps in how we check:

1. **The sign-in box does not take the keyboard focus.** When it opens, focus stays on the page
   behind it, and screen readers are not told that a dialog is open. With the Tab key you reach the
   fields only after the links at the bottom of the page.
2. **No "skip to content" link.** On every page the keyboard passes the top menu first.
3. **Some pages have no main region or no top-level heading.** This applies to the front page,
   Home, Chat, the App Catalog, Help, Ask for help and the operator's pages. Each operator page has
   the same browser title, "AIMEAT".
4. **The API reference at `/v1/docs`** comes from a third-party library, and its schema buttons do
   not show keyboard focus.
5. **At 320 px width** (the width that 400 % zoom gives on a laptop), three parts of the Messages
   page go past the right edge.
6. **No automated accessibility test.** A machine checks contrast only. The rest is the manual
   browser check above, and no test with a screen reader has been made.
7. **The desktop app and the documentation have no accessibility check.** The desktop app is in
   English and Finnish only.
8. **Apps built with the kit are not checked as a whole.** The kit gives accessible parts, but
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
