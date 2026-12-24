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
  animations under the reduced motion setting, and it walks the changed part with the keyboard:
  focus order, a dialog that keeps the focus and gives it back, names, one top-level heading. See
  [the frontend verification skill](.claude/skills/aimeat-frontend-verify/SKILL.md). The guide
  that apps are built by asks the same keyboard walk before an app is published.
- **An accessibility sweep of every page.** `pnpm a11y:sweep` opens every page of a node in Chromium,
  signed out and signed in, and checks it with axe-core against the WCAG 2.2 A and AA rules. It also
  checks that a page with navigation before its content starts with a "Skip to content" link, that
  the page has one main region and one top-level heading, and that it says its language. Each page is
  opened in the light theme, in the dark theme and at phone width, and its folds, menus and dialogs
  are opened and checked too. It runs every night on GitHub in two parts: every page of a fresh test
  node together with every page an app can be started from, and the public pages of aimeat.io. A red
  night opens an issue that names the pages. It is not part of the checks that run on every change.
- **Keyboard and screen readers.** Every page with a top bar starts with a "Skip to content" link,
  the web app and the standalone pages (front pages, Connect, Privacy, Terms, the API reference)
  alike. Every page has one main region and one top-level heading, and every operator page has a
  browser title of its own. The sign-in box takes the keyboard focus when it opens, keeps it inside
  until it closes, and then gives it back. Its errors are announced to a screen reader. Controls
  are at least 24 by 24 pixels, and a link inside text is underlined.
- **The documentation.** A check on every change refuses an image without a text alternative and a
  heading that skips a level in the Markdown people read here (`pnpm check:docs-a11y`).
- **The app kit does the wiring.** ATELIER, the kit that apps on a node are built from, gives form
  fields their labels and hints, writes errors in words, moves focus to the first problem, and
  gives tables real table structure. It follows the reduced motion setting of the operating system
  and has its own switch for less motion.
- **Languages.** The node's pages and the desktop app are in English, Finnish and Spanish, and
  each page says which language it is in.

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
| Safari 15.6 and later on macOS | Tested by hand. The defects found on Safari 15 were fixed in December 2026. The web pages are built for Safari 15 and later. Safari 26.4 on macOS Tahoe was tested by hand on 2026-12-21: page load, skip link, focus ring, the sign-in dialog and 200% zoom. There the sign-in dialog closed only on the second press of Esc; Safari's engine on Windows closes it on the first, and we have not found the cause. |
| Safari on iPhone and iPad | `pnpm safari:sweep` opens every page in Safari's engine (WebKit) at Mac, iPhone and iPad size and compares it with Chromium. The iPad was also tested by hand, and an iPhone with iOS 27.2 on 2026-12-21: the keyboard covered the sign-in fields, and the language buttons were 22 px high. Both were fixed the same day. |
| Firefox 162 on Windows 11 | Tested by hand on 2026-12-21: page load, skip link, focus ring, the sign-in dialog and 200% zoom. The front page had no skip link, and the look button's focus ring could not be seen; both were fixed the same day. |
| The desktop app on Windows, macOS 11 and later, and Linux (deb and AppImage) | It is built for each of the three on every change to it. |
| Screen readers: NVDA 2026.2 with Firefox 162 on Windows 11, VoiceOver with Safari 27 on macOS 27 | First tested on 2026-12-22, over a remote browser service: the front page and the sign-in dialog, and the feature list with NVDA only. Page title, landmarks, headings, field labels and the focus inside the dialog were read as they should be. We fixed what was not: sign-in errors were not read, Esc did nothing and said nothing once a field had text, the language buttons did not say which language is on, the skip link came too late for NVDA, and the wordmark was read as three links. Tested again on 2026-12-23 with NVDA: the language buttons say which language is on, both sign-in messages are read by themselves, and the skip link is read as the page loads. NVDA keeps the first Esc for itself when the focus is in a field, so there the message comes on the second press. The wordmark was one link, but its name was read three times. Tested again on 2026-12-24 with VoiceOver in Chrome 159 on macOS 27: the wordmark is read once, and the skip link, the language buttons and the sign-in messages are read. One message was not: with an error showing, the first Esc showed that a second Esc closes the dialog, and VoiceOver did not read it. We fixed that, and tested again the same day with VoiceOver in Safari 27: that message is read, and so are the wordmark (once), the skip link, the language buttons and the sign-in messages. The last two tests that day passed as well: VoiceOver in Chrome 159 reads that message while the error is showing, and NVDA in Firefox 162 reads the wordmark once and both sign-in messages. Every fix in this row has now been heard with a screen reader. The service did not pass on VoiceOver's own key commands, so its lists of headings, landmarks and links were not tested. |
| TalkBack, VoiceOver on iPhone, voice control, switch access | Not tested. |

## Known limitations

On 2026-12-20 we checked the node's pages with a keyboard by hand, and with `pnpm a11y:sweep` on a
test node: 149 pages in Chromium, signed out and signed in as the node's operator, and the desktop
app's two screens. We fixed what we found, and the sweep after the fixes found these barriers. With
them are the gaps in how we check:

1. **The API reference at `/v1/docs` comes from a third-party library**, Swagger UI. Its coloured
   method labels have too little contrast, the summary of an operation holds a control inside
   another control, and the small links of its own menu are under 24 pixels. We style the page from
   outside and do not change the library's markup.
2. **The sweep does not open everything.** It opens at most 14 folds, menus and dialogs on a page, one
   of each kind, and lists the rest in its report. A dialog that opens only from another dialog, and
   a page that needs content the test node does not have, are not measured. In the dark theme it
   checks colours only, because the structure is the same page's.
3. **Most accessibility checks do not run on every change.** A machine checks contrast and the
   documentation on every change. The sweep runs every night, so a defect it finds can reach the
   main branch for up to a day. Tests with a screen reader are made by hand, and so far they cover
   the front page, the sign-in dialog and the feature list, all signed out.
4. **Apps built with the kit are not checked as a whole.** The kit gives accessible parts, and the
   guide that apps are built by asks a keyboard walk before publishing, but no machine checks a
   finished app except the contrast of its look. The pages an app is started from are checked every
   night: all 24 genres and both app shells were measured on 2026-12-23, and what was found was
   fixed. An app that was started from one of them before that day keeps the page it was given.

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
