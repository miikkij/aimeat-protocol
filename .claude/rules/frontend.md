---
paths:
  - "**/aimeat/public/**"
  - "**/aimeat/src/static/**"
---

<!-- Moved verbatim from CLAUDE.md on 2026-09-13. It loads when Claude reads a file matching `paths`, not at session start. -->

## Frontend

A shape of the design language is a class in `poster.css`; a view sheet composes it and never writes the rule, the slab, the sun or the box itself.

Full architecture, component library, cache-busting and SSE: `docs/frontend-development-guide.md`. Three mechanisms bite often:

- **A new shared JS module** on an absolute path (`/js/services/foo.js`) needs an identity entry in the importmap in `public/spa.html`. `portal-spa.ts` tags it with its own content hash (`?v=`) automatically. A new view in `ROUTES` gets an entry too and is imported by its plain path, never with a query appended. Relative imports, bare specifiers and CSS need no entry.
- **Two folders of `public/views/` do not import each other in both directions**, and `public/js/` and `public/components/`, which every view uses, import no view folder (`pnpm check:folder-pairs`, in `check:fast`). A module that two page folders need goes to `public/js/` (no markup), to `public/components/` or to `views/shared/` (2026-12-27).
- **A route of its own that listens for `aimeat-live-update` opens the stream itself**: `useEffect(() => (session ? relayLiveUpdates(() => getSession()?.jwt) : undefined), [session])` from `/lib/live-updates.js`. Only that call (and the profile, admin, home and fleet shells) dispatches the event; a listener on any other route never fires, and the page keeps what it loaded with. Hit twice: the home's subroutes (2026-10-11) and the app structure page and App Catalog (2026-11-01, an app showed 4/8 "working" after it was published at 8/8).
- **Every profile or admin tab showing server data** re-fetches on the `aimeat-live-update` window event (static-data, pure-nav and push-pref tabs excepted):
  ```javascript
  useEffect(() => {
    const handler = () => loadData();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, []);
  ```

**The copy-paste connect instructions for an agent** are `aimeat/public/views/profile/agents/connect-prompts.js` (`buildAgentPrompt()`, `PLATFORMS`). A change there is checked against the `GET /` discovery (`src/routes/bootstrap.ts`) and the managed prompts (`src/routes/prompts.ts`), so the three tell an agent the same steps. (Moved from CLAUDE.md on 2026-11-15.)

**Live data arrives as an event, never by polling.** A page learns that something changed from the node's existing SSE transport (`src/routes/sse.ts`), never from a timer that asks again: in the SPA through `aimeat-live-update`, in an app through `AIMEAT.live` (`src/static/sdk-libs/live/`), and in a script the node injects into an app page through the same transport, one stream per app shared by the app's open tabs (`public/js/app-news.js`). The transport is already built to cost little: one connection per browser and origin shared by its tabs, changes coalesced to at most one frame a second, a frame that contains only domain names, nothing fetched while a tab is hidden, and reconnection with backoff. A `setInterval` that fetches, or a re-fetch on `visibilitychange` alone, is the defect this rule names. When the stream cannot serve a case, fix the stream: a visitor it cannot reach gets a ticket for what that visitor may read, and an event too coarse to act on says what changed. The same idle network check is in skill `aimeat-frontend-verify`: a request that repeats in 60 idle seconds is a bug. Ruled by Jouni on 2026-10-18 ("event based, ei todellakaan tehdä nyt pollauksia"), after a proposal to poll an app's version once a minute; until then the rule was only in `docs/coding-guidelines/architecture.md`, which no session reads unprompted.

Styling, in short: a new or changed Settings & Controls page or admin page calls the components in `public/components/` (`Action.js`, `Field.js`, `SettingsPage.js` and the rest) with data and writes no class; no inline `style=""` and no CSS constants in JS; colours and spacing from `theme.css` variables; no `rgba(255,255,255,…)`; all user-visible text through `t()`. The classic classes are for the old views only: there, button classes are `.btn-primary`, `.btn-outline`, `.btn-ghost`, `.btn-danger` and friends, with no `.btn` base class. **No emoji in the interface**: not in a heading, a button, a menu item, a dialog title, a label or a locale string; icons are inline SVG and the only symbols in text are `✓ ✗ → ↩` (the one that stays is the icon a person chose for their own app). Fonts, colours and shapes come from skill `aimeat-design-language`; full conventions and the browser verification protocol: skill `aimeat-frontend-verify`.

**A setting a person cannot read from its label explains itself.** A number with a range or a unit, a word from the system's vocabulary (scope, routing, embeddings, federation, threshold), or a choice whose options change behaviour in ways the label does not say: give the control `help="<term>"` (the field family, Check, SettingLine; `HelpLabel` for a Facts row's name, a heading or a column head) and write `explain.<term>.*` in en, fi and es in the same change: what it does, the range and default, what a lower and a higher value give, examples, when to change it. The facts come from the code that enforces the setting, never from the page text, because reading the code is what finds a page that promises something the server does not do. A grey hint that the explanation now contains is removed from the page; a live figure or a disclosure stays. The same words reach an AI through `aimeat_handbook_get { tier: "settings/<term>" }`, so the explanation is written once. Ruled by Jouni on 2026-10-02 (decision "A setting a person cannot read from its label gets a question mark"); the components are in the catalogue as `help-tip`, `tooltip` and `explain-dialog`.

## Gates for this area

- **Finished frontend changes are verified by driving a real browser** through the Playwright MCP server. The browser paths (`aimeat/test/browser/`, `pnpm test:browser`, nightly) cover the main paths only: a new page adds none, and a change that moves a step of one changes it in the same commit. → skill `aimeat-frontend-verify`
