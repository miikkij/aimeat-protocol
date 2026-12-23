# Dependency Management

## MANDATORY RULES

### Before Adding Any Package

1. **Check if it's actually needed.** Can Node.js built-ins or existing dependencies handle this?
2. **Check the license.** Permissive and no decision needed: the ids in `PERMISSIVE` in
   `aimeat/scripts/lib/license-inventory.ts` (MIT, Apache-2.0, the BSD licences, ISC, Python-2.0,
   OFL-1.1 and others), plus `ALSO_PERMISSIVE` in `aimeat/scripts/check-licenses.ts` (Zlib, WTFPL,
   CC-BY-4.0). Those two lists are the source; read them rather than this line. Anything else (GPL, AGPL,
   LGPL, MPL, SSPL, BUSL, a source-available licence) needs the developer's approval and an entry
   in `EXCEPTIONS` in `aimeat/scripts/check-licenses.ts` saying what the obligation costs an
   operator. `pnpm check:licenses` fails `pnpm gate` and CI otherwise.
3. **Evaluate the package:**
   - Active maintenance (commits in last 6 months)
   - Reasonable download count / community adoption
   - Small dependency tree (avoid packages that pull in 50+ transitive deps)
   - No known security vulnerabilities (`pnpm audit`)
   - TypeScript types available (built-in or `@types/*`)
4. **Prefer small, focused libraries** over large frameworks. One package per job.
5. **Document why** the package is needed in the commit message.

### After Adding/Updating Packages

```bash
cd aimeat

# Run security audit
pnpm audit

# If issues found, try to fix
pnpm audit --fix

# If auto-fix doesn't work, investigate and present options to user

# Licences, and the notices that have to follow them
pnpm check:licenses
pnpm gen:notices
```

**If `pnpm audit` reports high/critical vulnerabilities:**
1. Check if the vulnerability is in a direct or transitive dependency
2. Check if a patched version exists
3. Research if the vulnerability actually affects our usage
4. Present options to the user with risk assessment

---

## Licensing

AIMEAT is MIT and people run it commercially, so the question that has to keep being answerable is
"can a company ship this without a lawyer stopping them". Three tools answer it, and none of them is
a list anybody maintains by hand.

| Command | What it does |
|---|---|
| `pnpm check:licenses` | Refuses a licence outside the allowlist, a served file with no licence entry, a copyleft component with no source offer, and a GPL asset that is tracked or unmarked. Runs in `check:fast` (`FAST_CHECKS` in `aimeat/scripts/lib/check-registry.mjs`), so in `pnpm gate` and CI, and in `prepublishOnly` in `aimeat/package.json`. The pre-commit hook does not run it. |
| `pnpm gen:notices` | Regenerates `THIRD-PARTY-NOTICES.md`: every component, its copyright holder and its licence text in full. `pnpm check:notices` proves it is current; the pre-commit hook runs it when that file is in the commit. |
| `pnpm sbom` | Writes `sbom.cdx.json`, a CycloneDX 1.6 bill of materials. This is what a company's security review asks for. Generated on demand, not committed. |

**This section used to be a table of every dependency and its licence, and that is why it is not
one now.** By August 2026 it listed `isolated-vm` (replaced by `quickjs-emscripten`), `uuid ^13`
(shipping `^14`) and `typescript ^5.9` (shipping `^6`), because several hundred production packages
cannot be tracked by a human. A stale table is worse than none: it reads as an assurance. The gate fails on
the commit that introduces the problem, and the notices file is regenerated from the tree that is
actually installed.

### The two populations

Every licence tool in the ecosystem walks the npm tree and stops. That describes about two thirds of
what this node distributes:

- **The npm tree**, the production packages, read by `pnpm licenses list`. Dev dependencies are
  excluded on purpose: the toolchain does not ship, so it creates no obligation for anyone.
- **`aimeat/public/lib/`**, twenty-odd browser libraries fetched from a CDN and committed by hand.
  No npm tool has ever looked at them, and serving a file to a browser is distribution in the same
  sense a tarball is. [`licenses.json`](../../aimeat/public/lib/licenses.json) is their manifest and
  `LICENSES/` holds the texts. Six of them (p5, Phaser, PixiJS, Drawflow, Tailwind, daisyUI) are
  minified builds with no copyright line anywhere in the file, so copying the file satisfies
  nothing on its own.

Adding a file under `public/lib/` without an entry in `licenses.json` fails the gate.

### The three approved exceptions

Each is a decision with a date, not a suppression. The full reasoning is in `EXCEPTIONS` in
`aimeat/scripts/check-licenses.ts` and in the notices file. That list has five entries for these
three components, because a new major of p5 and of ffmpeg is a separate component beside the old one
(`p5v2`, `ffmpeg-core-0-12-10`), each with its own entry.

| Component | Licence | Why it is acceptable |
|---|---|---|
| `web-push` | MPL-2.0 | File-level copyleft, used unmodified. The obligation is the notice and a pointer to the source. Modifying a web-push file would put that file under the MPL. |
| p5.js | LGPL-2.1-only | Served unmodified as its own file at a stable URL. Nothing links it statically, so an app that calls it keeps its own licence. Text, notice and the exact source tarball are all in `licenses.json`. Approved 2026-07-16. |
| `@ffmpeg/core` | GPL-2.0-or-later | AIMEAT does not distribute it. Marked `"distribute": false`, untracked, skipped by the build's copy step, and installed on the operator's own machine by `pnpm vendor:libs`. Approved 2026-07-31. |

### What the desktop build adds

`aimeat-desktop` distributes two things the web node does not, and neither is a declared
dependency: the Node runtime, staged as a Tauri sidecar from the build machine's own installation,
whose 146 kB `LICENSE` contains the notices for OpenSSL, V8, ICU and the rest; and
`WebView2Loader.dll`, a Microsoft redistributable under Microsoft's terms rather than the MIT of the
crate it came from. `aimeat-desktop/scripts/stage-licenses.mjs` stages both, plus AIMEAT's own licence and the
generated notices, into the installer. It fails the build rather than shipping without them.

---

## Vulnerabilities, and keeping things current

Two scanners, because one of them cannot see a third of what this node ships.

| Command | Reads | Covers |
|---|---|---|
| `pnpm audit` | GitHub's npm advisory database | the npm tree |
| `pnpm scan:vulns` | OSV.dev, which aggregates about twenty sources | the npm tree **and** the browser libraries under `public/lib/` |

`pnpm scan:vulns -- --dev` adds the build toolchain, which does not ship but runs on the machine
that cuts a release. `-- --json` is the CI shape.

**The gap is not theoretical.** On 2026-08-31, `pnpm audit` reported zero vulnerabilities across
730 packages while the served libraries had six: a HIGH-severity arbitrary JavaScript execution
in PDF.js 6.1.200 (opening a malicious PDF), and five in Mermaid 11.15.0: prototype pollution twice,
CSS injection reaching outside the diagram, and two denial-of-service paths. Nothing had ever
scanned them, because they are committed files with no manifest above them and every dependency
tool in the ecosystem reads manifests. `licenses.json` gives each one a real package URL, which is
what a vulnerability feed matches on, so the licence work is what made the scan possible.

### The routine

- **`pnpm audit:security`** runs everything at once and writes a dated report: both scanners, the
  licence gate, the outdated list with the deprecated packages called out, and a fresh SBOM. This
  is the one to run before a release and the one to hand to a security review.
- **Weekly, automatic.** `.github/workflows/vulnerability-scan.yml` runs both scanners on Mondays
  and fails on a finding.
- **GitHub watches the npm tree and says so on the Security tab.** Dependabot ALERTS are on;
  dependency review fails a PR that introduces a vulnerable or copyleft dependency; CodeQL,
  Scorecard and secret scanning with push protection all run.
- **There is deliberately no `.github/dependabot.yml`, and no automatic security-update PRs.**
  This is a decision, not an omission, and it has been re-made by mistake once: a solo maintainer
  does not want a queue of bot pull requests, and alerts on the Security tab give the same
  information without the noise. The cost is that nothing opens a fix PR for you, so the Security
  tab is a place you go and look. If you ever want the PRs, the switch is
  `dependabot_security_updates` in the repository settings, and a version-update config file after
  that; do not add either on a whim.
- **By hand, when you want to look:** `pnpm outdated` for the list, `pnpm update` for everything the
  ranges already allow, `pnpm add <pkg>@latest` for a deliberate major.
- **After any of them:** `pnpm check:licenses && pnpm gen:notices`, then `pnpm check:fast` once and
  `pnpm ready` (CLAUDE.md, "Git, sessions and coordination"). For a change to the dependencies
  `pnpm ready` runs three suites on PostgreSQL, and CI's guard tier on both backends follows on `main`
  (`aimeat/scripts/lib/ready-reach.ts`); `pnpm gate --postgres` gives a local picture of the guard
  tier on the production backend before that, never beside `pnpm ready`. A dependency bump is a
  change to what users run.
- **And record it.** A security update, a runtime update or an accepted advisory goes into the
  Security register on aimeat.io (organism AIMEAT SECURITY, workspace `ws-mvkjtfqtfgn`) with the app
  tool `change_add` of `tietoturvakartta.html` (package, from, to, the CVEs and advisories it closes,
  the commit) or `exception_set` (with an end date). Skill `user:happydude500001/tietoturvakartta` has
  the fields.

### Advisories we accept

`pnpm.auditConfig.ignoreGhsas` in `aimeat/package.json` lists the advisories `pnpm audit` skips. An
entry goes there only when no fixed version exists and the vulnerable code cannot receive input from
outside. Each entry has its reason here, and it leaves the list when a fix ships.

| Advisory | Package and path | Why it is accepted | Accepted |
|---|---|---|---|
| GHSA-vfj7-8cjw-p6xm (CVE-2026-93687) | `braces` ≤ 3.0.3 via `kysely-codegen > micromatch` (dev only) | No fixed `braces` exists. `kysely-codegen` is a CLI a developer runs by hand to regenerate `db-types.ts` from our own database; the brace patterns it expands come from its own options, never from a request. The node does not ship it. | 2026-10-22 |

### The one outbound call that must not use safeFetch

`src/services/consul-config.ts` talks to the Consul agent with plain `fetch`, and that is deliberate:
`safeFetch` refuses private and loopback addresses unless `AIMEAT_ALLOW_PRIVATE_EGRESS` is set, and a
Consul agent is on one in every real deployment, so routing it through there would break the feature
for everyone who uses it. The URL is `AIMEAT_CONSUL_URL` read from config at boot, and no request,
principal or stored record can influence it. That is the carve-out
`aimeat/security/outbound-fetch-exemptions.json` exists for, and the entry there says so.

This came up when the deprecated `consul` package was removed (npm: "no longer supported", no
successor named). Three calls were all it was used for. **The way to verify a rewrite like this
without a container is a fake server that speaks the real protocol**, the way the SAML code is driven
against a fake IdP that signs real responses: `test/unit/consul-config.test.ts` stands up an HTTP
server answering as a Consul agent and proves the base64 decode, the ACL token header, the
datacenter parameter, 404-means-no-keys, a null value being skipped rather than applied as empty,
and Consul's `false` answer to a write being treated as the refusal it is.

### The monthly cycle for the browser libraries

Three commands, and none of them opens a pull request:

| Command | Answers |
|---|---|
| `pnpm outdated:libs` | What moved upstream: our version, the newest release on the line we pin (which replaces the file in place with no decision), the newest one overall, how old the bytes we serve are, whether anybody still releases it. |
| `pnpm libs:usage -- --node https://aimeat.io` | Which published apps load which FILE: directly, through a served SDK lib or cortex pack that can load it (`aimeat-markdown` loads Mermaid), and whether the portal loads it. Reads public endpoints only, so it needs no token. |
| `pnpm audit:security` | Both of the above plus the vulnerability scanners and the licence gate, as one dated report. |

`.github/workflows/library-freshness.yml` runs the first two on the first of the month and keeps the
output as an artifact for 180 days. It does not fail on a version behind, because four files are
behind on purpose and a job that is always red says nothing.

**`libs:usage` is the one that turns a guess into a decision.** The major-pin policy keeps an old
file forever so apps naming it keep working, and "forever" is only correct while somebody is still
using it. The first run against production, on 2026-08-31, found 146 apps and said: three.min.js
(r128) is loaded by 5, p5@1 by 2, phaser@3 by 1, ffmpeg-core@0.12.6 by 1. So none of the four frozen
files can be retired, and that is now a fact rather than an assumption. It also showed what the
platform really rests on: daisyUI in 58 apps and Tailwind in 56, against 8 for Chart.js.

The scan cannot see an app published on another node or a draft that is not published yet, so zero
apps means "retiring this is a decision rather than a risk", never "delete it".

Until 2026-10-25 it counted only the paths written in an app's own HTML, and printed Mermaid, KaTeX
and Motion with zero users while the markdown renderer, the living document and the Atelier kit load
them for 21, 2 and 78 apps. It now reads which `/lib/` paths each SDK bundle and bundled cortex pack
loads from this checkout, so against a node on older code the "via lib" column can differ by what
changed since.

### Updating a browser library under public/lib/

No dependency tool does this one: not Dependabot, not `pnpm update`, not `pnpm audit`. The reason
is not that these files are fetched at install time; almost all of them are committed to the
repository like any other source file. It is that **they have no manifest above them.** Every
dependency tool in the ecosystem starts from a package.json or a lockfile and walks down;
`public/lib/phaser@3.min.js` is a file in a directory, so there is nothing for such a tool to walk.
That is what `licenses.json` fixes: it gives each file a real package URL, which is what
`pnpm scan:vulns` matches against a vulnerability feed. An update is four steps, and they must all
happen together.

**A minor or patch replaces the file in place, same filename, no app changes:**

1. Fetch the new build over the old path.
2. Update the version in `public/lib/VENDORED.md`, in `public/lib/licenses.json` (version **and**
   `purl`, or the scan keeps checking the old version) and in the library's pack in
   `src/data/library-packs/` (`vendored.ts` or one of the `vendored-*.ts` files).
3. Append a `changelog` entry to that pack. It is written **for an AI**: what changed and what it
   means for apps already published.
4. Verify in a real browser that the library still does its job, then `pnpm gen:notices` and
   `pnpm check:licenses`.

**A major ships beside the old file, which is never touched again.** This is the path that
keeps published apps alive, and it was first walked on 2026-08-31 for p5 2, Phaser 4 and ffmpeg
0.12.10. Steps 1 to 4 as above, writing to a NEW path (`p5@2.min.js`, `ffmpeg-core@0.12.10/`), then:

5. Add a NEW component in `licenses.json` for the new file. The old entry stays, and gets
   `supersededBy: '<new component id>'`. That is what makes `pnpm outdated:libs` print it as
   `frozen` with its successor named, instead of nagging as "a major behind" forever.
6. Add a NEW pack in `src/data/library-packs/`, and set the old pack to `status: 'deprecated'` with
   `supersededBy: '<new pack id>'`. The old pack then disappears from the build-app prompt while
   the old FILE keeps being served, and a model told not to use the old one is told what to use.
   A new pack is `status: 'preview'` until it has a demo template and an AEB run.
7. If the new major breaks code written from memory, set `modelTier: 'frontier'` and write the one
   load-bearing gotcha into `apiCaveat`. p5 2 removing `preload()` is the example: a model will
   emit it from memory and the sketch silently never draws.
8. `pnpm libs:usage` before ever considering removing the old file. While one app loads it, it stays.

**Two traps that cost a broken app each, both now written into `licenses.json`:**

- **Take every file of a library from the SAME upstream build.** preact from one esm.sh variant and
  hooks from another gave two different `options` objects, every hook ran outside a render, and the
  SPA died with "AIMEAT failed to start". The library was fine; the fetch was wrong.
- **A file that imports a sibling relatively cannot work here.** `stampAssets()` in `src/routes/portal-spa.ts` stamps
  `?v=<content tag>` on every importmap entry, and a relative `./preact.mjs` does not have that query, so the same file
  arrives twice under two URLs, as two modules. The vendored build must import the bare specifier.

And the reason step 4 says a real browser: every one of those failures compiles, typechecks and
passes the unit suite.

---

## Security Overrides

`pnpm.overrides` in [`aimeat/package.json`](../../aimeat/package.json) patches known vulnerabilities in transitive dependencies. Read the list there; it is not copied here, for the same reason the licence table above is gone.

When adding new overrides:
1. Document which vulnerability (CVE) it fixes
2. Test that the override doesn't break functionality
3. Plan to remove once the direct dependency updates
4. Keep the range inside the major the dependents asked for (`^2.1.4`, never `>=2.1.4`); when dependents of several majors overlap the selector, name each major (`^7.3.5 || ^8.0.0`). `pnpm check:overrides` refuses an open value and says why (`aimeat/scripts/lib/override-ranges.mjs`). After a change, `pnpm install` so `pnpm-lock.yaml` records it.
5. Add the same rule to the npm `overrides` field beside it (a parent rule `a>b` becomes `"a": { "b": … }`). npm reads neither the `pnpm` block nor `pnpm-lock.yaml`, and `aimeat/test/unit/npm-shrinkwrap.test.ts` refuses the two lists when they differ. A removal (`"-"`) has no npm form and stays only in `pnpm.overrides`.

The published npm package includes `aimeat/npm-shrinkwrap.json`, so `npx aimeat` and `npm install -g aimeat` install the versions `pnpm-lock.yaml` pins, with pnpm's integrity hashes and every override applied, removals included. `pnpm gen:shrinkwrap` writes it from `pnpm-lock.yaml` (prepublishOnly and the nightly pack-smoke run it; the file is not tracked) and refuses to write one that breaks an override or resolves differently from the lock. `aimeat/scripts/pack-smoke.mjs` installs the packed tarball with npm and checks the installed tree against both.

---

## Package Management Commands

```bash
# Add a new dependency
pnpm add <package>

# Add a dev dependency
pnpm add -D <package>

# Update all dependencies
pnpm update

# Check for outdated packages
pnpm outdated

# Security audit
pnpm audit

# Fix audit issues
pnpm audit --fix

# Check why a package is installed
pnpm why <package>

# Licences: the gate, the notices, the bill of materials
pnpm check:licenses
pnpm gen:notices
pnpm sbom
```

---

## Decision Checklist

When evaluating whether to add a package, go through this checklist:

- [ ] Is there a Node.js built-in that does this? (`node:crypto`, `node:fs`, `node:url`, etc.)
- [ ] Do existing dependencies already cover this? (e.g., `ajv` for validation, `zod` for schemas)
- [ ] Is the license permissive? If not, has the developer approved it, and is the obligation written down?
- [ ] Is it actively maintained? (check GitHub activity)
- [ ] Is the bundle size reasonable? (check bundlephobia.com)
- [ ] Does `pnpm audit` pass after installation?
- [ ] Are TypeScript types available?
- [ ] Have I documented why this package is needed?
- [ ] Does `pnpm check:licenses` still pass, and did I run `pnpm gen:notices`?
