---
name: aimeat-frontend-verify
description: AIMEAT frontend rules: the styling conventions to write to, and how a finished change is verified by driving a real browser through the Playwright MCP server (three viewports, repaint count, idle network log). Use before writing or editing anything under public/views, public/components, public/js, public/css, locales or an HTML page, and again when that change is done or an AIMEAT app has been published.
---

# Verifying a finished frontend change

**Drive a real browser through the Playwright MCP server** (`.mcp.json`). That is how a finished change is verified. The browser paths in `aimeat/test/browser/` (`pnpm test:browser`) are for the main paths only and the nightly runs them: a new page adds no path there, and a green run does not verify your change. When your change moves a step of one of those paths, change that path in the same commit.

**Trigger:** a completed change to `public/views/`, `public/components/`, `public/js/`, `public/css/`, `locales/`, or a `*.html` page, or a published single-file AIMEAT app (`aimeat_app_publish`). Mid-development is not the trigger; done is.

Against your own sandbox node (`pnpm sandbox`, port 40600 upward, owners and passwords in `aimeat/.sandbox.json`; restart it to pick up a backend change), not the shared dev server on 40050, which belongs to the developer and may be restarted by another session: navigate to the page, reach the authenticated state, perform the real interactions, and confirm the expected result actually happens. Elements appear, data persists, edits and deletes take effect.

**A published app is checked signed in, in the sandbox, before anyone sees it in production.** Publish it to the sandbox (`POST /v1/apps` with an owner token, sent to `baseUrl` in `.sandbox.json`) and open `<webUrl>/v1/apps/<owner>/<file>?mode=inline` in the browser: it redirects to the app's own origin, `<name>.apps.aimeat.localhost:<port>`, where the pill's Sign In opens the same grant window as on aimeat.io; sign in there with a sandbox owner. Signed in on `<webUrl>` first, the app signs itself in silently, as on aimeat.io. `webUrl` (`aimeat.localhost`) is for the browser and `baseUrl` (`localhost`) for curl and scripts, because Node does not resolve `aimeat.localhost` on Windows; a browser takes bare `localhost` and `apps.localhost` for two sites, so the silent sign-in does not work there.

**An HTML page of a workspace is checked in its frame, in the sandbox.** The sandbox runs the page host at `pages.aimeat.localhost:<port>`, as aimeat.io runs it at pages.aimeat.io: open the page in the workspace view (`<webUrl>/v1/profile?tab=organisms`), or share and publish it and open its viewer link. The page loads only inside the frame; opened in a tab of its own it goes to the viewer, so a direct load of a `pages.aimeat.localhost` address proves nothing.

**An app that reads mail or asks a model is checked on the sandbox's stand-ins.** The first owner is connected to a test mailbox (19 sample messages, a PDF invoice with a text layer and a scanned one, and one request for a quote that a definition with its own class `quote` sorts; the connection id is `mailbox` in `.sandbox.json`), and the node's decision model and completion model are local stand-ins that answer each sample with the class and fields a person would give it. A batch, a classification or an extraction therefore runs in the sandbox with no paid key, and its result is known before you look. For a real model, add an openai-compatible provider and call it with the bare model id (`qwen/qwen3.7-flash`): a catalogue ref (`openrouter:qwen/qwen3.7-flash`, the form `AIMEAT.ai.models()` and the kit's model field give) still answers from the stand-in at cost 0, so read `route.answeredBy` beside each result. Speech to text has a stand-in too: every recording is answered with one short Finnish meeting note, so a recorder's path from audio to text can be run. Sending mail goes nowhere by default: the sandbox sends nothing, and a send answers that mail is off. Started with `AIMEAT_SANDBOX_SMTP=1`, the node sends to a loopback mail sink on its port plus 110, which keeps the last 200 messages and delivers none; `GET http://127.0.0.1:<port+111>/mails?to=<address>` answers the newest first, with the links in each, so a mailed link (a booking confirmation, a quote's acceptance link) can be opened. The calendars (Google and Microsoft, reading and writing), the company registers (YTJ and VIES) and the answer services of the visibility answer test are stand-ins as well, and OpenRouter's EU and United States addresses answer from the same stand-in as its main one, so no call leaves the machine; `AIMEAT_SANDBOX_REAL_REGISTERS=true` uses the real registers. A spent AI allowance is seen by starting the sandbox with `AIMEAT_SANDBOX_FREE_MODEL=openrouter/free` (and `AIMEAT_GOOSE_BIN` for the chat) and spending the stand-in's key with `POST http://127.0.0.1:<port+100>/sandbox/ai-key {"limit":0.01,"usage":0.02}`; `{}` takes the limit away again.

**A page about agents and the machines that run them is checked with `pnpm sandbox:machines`.** It leaves two stand-in machines on the sandbox while it runs (one connected, one away), agents on them that work by the clock, when asked and when written to, one agent that waits for the absent machine and one proposal that waits for the owner, and it puts the first owner on the finished home. The completion stand-in also answers the home's "new agent" sentence with a draft. Sign in with the password, as `pnpm sandbox` does for every owner: its tokens come from the password sign-in and last a day, so a browser sign-in in between changes nothing for them. A page as it reads on a node that takes no computers (the connector tunnel off, as on orgnode.example on 2026-10-14) is checked on a sandbox started with `AIMEAT_SANDBOX_TUNNEL=false pnpm sandbox`.

**A page that needs a worked example is checked on a sandbox demo: `pnpm sandbox --demo <name>`.** It brings the sandbox up as usual, then puts the example on it and prints each address to open with the account to sign in as. `team-workflows` is an organism whose workspace has workflows with runs in several states, a workflow waiting for its doer, a draft and a group (for the Workflows page and the workspace view); `directory-groups` is an identity provider connection bound to that organism, with users and groups a directory sent over SCIM (for the organism's Groups panel and the admin SSO page; it turns `sso.enabled` on); `all` runs both. `game-pipeline` is a game studio organism with three workspaces whose workflows loop, branch, run a sub-workflow in another workspace and have spending limits, with runs done, waiting at a loop's limit, with every child run refused, and stopped at the limit (for a workflow's structure, health and cost and a run's loops, branches, child runs, spending and run log); it needs the sandbox's own model stand-in, so it runs by name only and not in `all`. `--demo` alone lists the demos. A demo reads what an earlier run made, so running it again adds nothing; `--reset` first gives a clean one.

**An app built from an approved drawing is compared with it before Jouni sees it: `pnpm ui:compare`.** Publish the approved genre (or the page he approved) to the sandbox beside the app, then, from `aimeat/`:

```bash
pnpm ui:compare --ref <genre url> --app <app url> --click "Setup" \
  --login <owner>:<password> --node <sandbox baseUrl> --app-ref <owner>/<file>
```

It signs the app in (the node's window, as a person does), opens the same view on both with `--click`, and reports two readings into `aimeat/.ui-compare/<time>/`: the kit parts only one screen has and every style that differs on a part both have (background, border, radius, shadow, font, padding), and a pixel diff picture. Parts and styles are the finding; the pixel share also counts different data, so read `diff.png` and `app.png` beside `ref.png` rather than the number. Run it once per view the drawing shows. One app went to Jouni with a grey paste box and separate setting boxes where the drawing had a white box and one card; this reading names both.

If you could not drive the browser (MCP unavailable, server down, no credentials), say so. Do not report it as working.

## A change to the look is one of two kinds, and says which

The look stays as it is, and one kind of thing uses the same component on every page
(Jouni). Every step of UI work is one of two kinds, never both in one step:

- **A move.** Code, class names and CSS change place (into a component, into a shared sheet);
  nothing is decided about the look. Criterion: **no visible difference from the old code**.
- **A unification.** Two or more looks of one kind of thing become one component. Criterion: every
  page that uses it shows **the look Jouni chose in aimeat-design-lab** from the existing variants
  shown side by side, and **every other pixel on those pages is unchanged**. Nothing is designed
  from nothing: the look is one that exists today, or one he composed from them.

How both are proven:

1. Run the code from before the change beside the new code, on the same data (a second sandbox from
   the old commit). Prefer data as full as production's: long lists, long chats, tables in answers.
   The sandbox's two apps hide what dense rows do.
2. Compare each page side by side at 1280x900, 390x844 and 1280x460, light and dark. A move must
   read 0.00 % changed pixels. A unification masks the unified component's area, reads 0.00 %
   everywhere else, and its crop is compared with the picture of his decision.
3. **List every visible difference no decision covers**, with its before and after crop. The builder
   does not label a difference as acceptable ("unification", "consistent", "the part's standard
   look"); the list goes to Jouni. A difference stays only if he chose it by name.
4. Show him the result before it reaches `main`.

Ask before the first line of work when his words, or two rules, read two ways or leave no room for
the goal. The first attempt (rolled back in `cee2cbaf5`) changed the look without his decision; the
second kept every pixel and unified nothing, because its plan forbade unifying. Zero overflow, zero
console errors, a green gate and green CI are floors, not the verdict.

## Measure, don't glance

Mandatory when the surface has a dialog or overlay, or reads live data. A clean console, compiling JS and one screenshot at one size are proxies, and proxies generalise badly: an overlay verified only at 390px shipped rendering below the footer on desktop, and an app reported as "0 console errors" was repainting its open dialog every second.

Run all four and report the numbers.

1. **Three viewports, every interactive surface:** 390x844, 1280x900, and **1280x460**. The short one catches centring and overlay bugs (clipped top, unscrollable, rendered below the page). At each: `scrollWidth - clientWidth === 0`, dialog top edge >= 0, close control reachable. When the overflow is not zero, do not guess the culprit; list it. The element whose right edge passes the viewport is usually not the one you expect (a flex or grid item whose automatic `min-width` is its content, so a horizontally scrolling strip inside it holds the whole page open):
   ```js
   () => { const w = document.documentElement.clientWidth; const out = [];
     document.querySelectorAll('body *').forEach(el => { const r = el.getBoundingClientRect();
       if (r.right > w + 2 && r.width > 0 && getComputedStyle(el).position !== 'fixed')
         out.push((el.id ? '#' + el.id : '') + '.' + String(el.className).slice(0, 36) + ' r=' + Math.round(r.right)); });
     return out.slice(0, 12); }
   ```
   The outermost entry is the one to fix (`min-width: 0` on the item, `align-items: stretch` on a column container); the rest are its children. An entry inside a box that scrolls sideways on purpose (`overflow-x: auto`, a row of filter tabs) is reachable by scrolling and is not a fault; one inside `overflow-x: hidden` or `clip` is cut off and is.
2. **Live channel connected, dialog open, count repaints:** `MutationObserver` on the open panel's content node, 20 seconds while other activity happens on the account. Expected zero. Above zero means a live event is repainting what the user is reading.
3. **Network log after 60 idle seconds:** a repeating full listing is a bug even when nothing visibly breaks. It is an unintended poll.
4. **Keyboard and names (WCAG 2.2 AA, the target in `ACCESSIBILITY.md`):** `pnpm a11y:sweep --sandbox --signed-in --looks light,dark,phone --open --only <path>` runs axe-core on the page in both themes and at phone width, with its folds, menus and dialogs opened, and checks one main region, one `<h1>`, the page language and, on a page whose navigation comes before its content, a skip link as the first Tab stop (`--pages a,b` visits paths the node's own list does not hold, such as a folder served for the desktop app's screens); report its rules by name, zero is the pass. Then press, do not read: Tab through the changed part and say where the focus went at each press; a dialog or overlay takes the focus when it opens, keeps Tab inside, and gives the focus back to its opener when it closes, by every way out. A control with no visible words gets a name (`aria-label`), a control with visible words is named by them, and a field's label points at it (`for`).

Then verify the **feature**, not the render: perform the real interaction and confirm the result appears and persists. "It didn't crash" is not a pass. Scroll a page that is meant to scroll with the wheel (`page.mouse.wheel(0, 900)`, then read `window.scrollY`), at a wide size too: a scripted click scrolls the page even when `overflow: hidden` left on the root stops a person from scrolling it.

App builders are served the same gate in two places: the section "Finishing" of the Atelier specification (`src/services/builder/atelier-prompt.ts`: every size in both themes, no horizontal overflow, every state, no console errors) and its platform section `verify` (`VERIFY_SECTION` in `src/data/builtin-skills.app-builder-common.ts`). Keep the three in step. The "Before you call it done" section of `src/services/builder/app-prompt.ts` belongs to the retired Classic text and is served to nobody.

## An Atelier app is accepted beside the genre it forked

For an app on the Atelier track the numbers above are the minimum, not the verdict. Screenshot it at **390 and 1440, in both themes**, open the genre it names in `<meta name="aimeat-register">` (`/v1/app-templates/genre-<id>`, or the genre list at `/v1/designbook?kind=genre`), and place the two pictures **side by side**. Then ask, while looking: **would this pass beside the genre?**

That question is the acceptance criterion, and it exists because the metrics answered yes on pages the developer then rejected: three Design Book showcase pages passed element counts, overflow zero and a green contrast matrix while reading as "the same dashboard in new paint". A screenshot beside the genre is what catches a costume.

Under the picture, nine measured checks, all reported as numbers:

| Check | Passes at |
|---|---|
| Page width | `scrollWidth === clientWidth` at 390 and 1440 |
| Past the edge | no element whose right edge passes `clientWidth + 2`, **including inside a box with `overflow-x: clip` or `hidden`**: the width check is blind to those |
| Text size | no visible text under 11 px |
| Tap targets | at 390, no control under 40 px in either dimension |
| Contrast | 4.5 for body text, 3.0 for ≥24 px or ≥19 px bold |
| Reduced motion | zero animations whose computed duration is over 1 ms |
| Keyboard and names | every control reached by Tab in reading order with a visible focus; a dialog keeps the focus while open and gives it back; every control, field and frame has a name; one `<h1>`, one main region |
| Console | zero JavaScript errors |
| The pill's switches | pressed, not looked at: the language switch moves `<html lang>` **and** every text the page itself renders, English to Finnish and back, in the middle of using the app, and what the person was doing survives it. **Fewer than two languages in `<meta name="aimeat-locales">` is a FINDING, not a reason to skip**: `en fi` is the default here, and one language passes only when Jouni asked for one in so many words. The language of the conversation is not the app's language list. On 2026-09-19 a build declared `content="fi"` on its own, this line let the check be skipped for it, and a page with a Finnish bar over English content was called done; the mode buttons take `data-theme` away from its current value and back, unless the page declares `<meta name="aimeat-light" content="fixed">`, where both are `disabled` and say why |

And one measurement only phone width reveals: a kit component that declares `container-type` cannot restyle itself from its own container query, so a fold can succeed and leave the detail pane at 40 % of its panel with no error and a correct page width. When the change touches `listDetail` or another container-query component, measure the panel's width against its container's at 390.

## Four things a metric will never tell you

Automated checks prove overflow, contrast and element counts. They say nothing about these, and all four came from the developer having to point at something visible in a screenshot I had already taken.

1. **Look at the screen a VISITOR sees first**, not only the inner view you were working on. A missing header or sign-in pill on the first-touch screen passes every metric.
2. **Check column alignment and the style register**, not just whether an element exists. A per-row grid with an auto column drifts out of line, and an arcade sticker style dropped into a serious tool is wrong even when it renders. The register to check against is the one the screen declares: the node's own screens follow skill `aimeat-design-language`, an app follows the Design Book genre it forked, never the node's look.
3. **An empty state reads as broken**, not as "nothing has happened yet". Prefer a cumulative counter that is always populated ("this node has X apps, Y organisms, Z agents") over an event feed that can be empty.
4. **The primary action belongs on the landing surface.** If an app's main use is "copy a prompt for your agent", the button that opens it goes in the hero or toolbar, with the requirements written out in plain language and the prompt visible. A prompt reachable only through a help page makes the whole product look broken while the mechanics work.

**"Mobile-optimised" means using the phone properly, not trimming chrome.** For a focused view (a chat thread, an editor, a wizard) go full screen: lift it out of the profile shell with `position:fixed; inset:0` and hide the shell chrome, handle the on-screen keyboard from the start (`interactive-widget=resizes-content`, a `visualViewport` fallback, `env(safe-area-inset-*)`), and replace a heavy desktop widget with a native-feeling control. Pattern and the portal's own traps: `docs/frontend-development-guide.md` under Mobile & Responsive UX; the general phone traps: `mobile-means-fullscreen` and `keyboard-viewport` in `aimeat/src/data/appdev-pitfalls.ts`.

## Styling rules that get caught here

Full guide: `docs/frontend-development-guide.md`. The ones that recur:

- **A new or changed Settings & Controls page or admin page calls the components and writes no class.** It passes data to `components/Action.js`, `Mark.js`, `Note.js`, `List.js`, `Facts.js`, `Field.js`, `SettingsPage.js` and the rest of `public/components/`; a component draws its own class names and the `poster.css` shapes. Find the part in the component catalogue (`src/services/ui-library/entries-*.ts`) or the design lab before you write markup. Skill `aimeat-design-language` says why.
- No inline `style=""` for layout, colour, spacing or typography, and no CSS constants in JS. All CSS in external `.css` files.
- Colours, spacing and typography come from `theme.css` variables. Never hardcode `#E8564A` or similar in JS.
- No `rgba(255,255,255,...)` in CSS (dark-theme-only). Use `var(--card)`, `var(--border)`, `var(--bg-dim)`, `var(--surface)`.
- **The classic classes are for the old views only**, the ones not yet on the components, and the classic shell is not extended. When you edit such a view: button classes are `.btn-primary`, `.btn-outline`, `.btn-ghost`, `.btn-danger`, `.btn-success`, `.btn-info`, `.btn-danger-solid`, with no `.btn` base class (`class="btn btn-*"` is wrong); view classes have the prefix `pf-` profile, `gn-` portal, `adm-` admin; section headers use `.section-title` + `.section-desc`; the shared parts are in `views/profile/shared.js` and `views/admin/shared.js`.
- All user-visible text through `t()`.
- No emoji in the interface: not in a heading, a button, a menu item, a dialog title, a label, a
  notice, and not inside a locale string, where they hide until the screen is up. Icons are inline
  SVG; the only symbols in text are `✓ ✗ → ↩`. The one emoji that stays is data: the icon a
  person chose for their own app. Full rule and the reason: skill `aimeat-design-language`.

Campsite rule: fix inline styles, `btn btn-*` and `rgba(255,255,255)` in files you touch.
