---
name: aimeat-release
description: How a release of this repository is made ready, tagged and checked, for each of its three release lines (the node on npm, the MCP registry and GitHub Releases; aimeat-crewai on PyPI; the desktop app's installers), and how to audit that GitHub, npm, PyPI and the MCP registry agree with the manifests. Use when Jouni asks for a release or a version bump, when a GitHub release or its notes are written, and when asked whether the releases, tags, packages or registries are up to date.
---

# Releasing AIMEAT

A release here is three separate lines, and each has its own version, tag and registry. A line is
released only when it has changes since its last tag. The session does everything up to the tag,
the GitHub release and the audit. **`npm publish` is Jouni's**, always.

| Line | The version is in | Tag | What the tag starts | Where it lands |
|---|---|---|---|---|
| Node | `package.json`, `aimeat/package.json`, `openapi.yaml` (`info.version`), `server.json`, written by `pnpm release:bump` | `vX.Y.Z`, annotated, message `AIMEAT X.Y.Z` | `publish-mcp.yml`: the MCP registry entry `io.aimeat/aimeat` | npm `aimeat` (Jouni's `npm publish`), a GitHub release the session writes |
| aimeat-crewai | `python/aimeat-crewai/pyproject.toml`, and `uv.lock` beside it | `aimeat-crewai-vX.Y.Z` | `publish-aimeat-crewai.yml`: PyPI | PyPI `aimeat-crewai`; no GitHub release, by practice |
| Desktop app | `aimeat-desktop/package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` | `desktop-vX.Y.Z` | `release-desktop.yml`: installers for Windows, macOS and Linux | the GitHub release `desktop-vX.Y.Z`, and the workflow rewrites `desktop-latest`, which the app's updater reads |

Every tag workflow first runs `aimeat/scripts/release-ready.mjs`: CI green on the exact commit, the
nightly sweep green (or a green nightly of an earlier `main` commit from the last 24 hours), the
commit on `origin/main`, and the tag equal to the manifest version. `npm publish` runs the same gate
in `prepublishOnly`. A security release may pass a nightly that is not green with a
`Red-Nightly: <reason>` line in the annotated tag's message; never a red CI.

## The tag needs Jouni's yes

Push a tag only when Jouni asked for the release in this conversation. Before the push, show him the
exact commands (`git tag -a …` and `git push origin <tag>`) and the commit they name, and push after
his yes. A tag starts a publish that cannot be taken back: a version on npm, PyPI or the MCP registry
stays there.

## Node release, in order

1. **Read the state of `main`.** `gh run list --workflow ci.yml --branch main --limit 3` and
   `gh run list --workflow e2e-full.yml --limit 3`, and the open incidents on the board
   (`board_read { project: "aimeat-protocol" }`). Fix every red suite in this session (Jouni's
   global rule for a requested release), through the normal finishing order.
2. **Pick the version.** Jouni names it, or propose the next minor when there are `feat` commits
   since the last `v` tag (`git log --format=%s vPREV..origin/main | grep -cE '^feat(\(|:|!)'`).
3. **Bump.** In your worktree, `pnpm release:bump X.Y.Z`. It writes every carrier, regenerates the
   notices and the capability map, and runs the tests that read the version. Commit only the files
   it lists, as `chore(release): X.Y.Z`. The repository's gate, which Jouni's global rule for
   a release asks for, is `pnpm check:fast` here and the full sweep of step 4; there is no other
   gate command. Then `pnpm ready`.
4. **Start the nightly for the release commit.** When `origin/main` is the release commit:
   `pnpm nightly:preflight --dispatch`. Wait for `e2e-full.yml` to end, and read its jobs
   (`gh run view <id> --json conclusion,jobs`).
5. **Tag, after Jouni's yes.** `git tag -a vX.Y.Z -m "AIMEAT X.Y.Z" <sha>` and
   `git push origin vX.Y.Z`. Then read the `publish-mcp.yml` run of the tag to its end.
6. **Write the GitHub release** (next section) and create it:
   `gh release create vX.Y.Z --verify-tag --title "AIMEAT X.Y.Z" --notes-file <file> --latest`.
   `--verify-tag` refuses to make a tag of its own; `--latest` moves the Latest mark.
7. **Hand npm to Jouni** with the exact command: `cd aimeat && npm publish`, from a checkout at the
   tag. After he says it is done, run the audit below. Its npm line must show the new version.

A release is not done until the audit has no row that the release left wrong.

## The GitHub release notes

The notes are text for people outside the project, so they follow skill `aimeat-writing`, in
English, and every claim is checked against its source before the release is created.

- **Source.** `git show vX.Y.Z:aimeat/public/changelog.json`. Its `entries` carry `date`, `kind`
  (`feature`, `fix`, `security`), `highlight`, `title.en` and `body.en`. Take the entries dated after
  the previous `v` tag's commit date (`git log -1 --format=%ci vPREV`) up to the tag's.
- **Shape**, the same as v4.3.0 and v4.7.0:
  - one opening paragraph: what release it follows, which npm releases between the two tags it
    carries (`npm view aimeat versions --json`), the commit count
    (`git log --oneline vPREV..vX.Y.Z | wc -l`) and the `feat` count, and how a new node starts
    (`npx aimeat init`, `npx aimeat start`, a link to the npm package);
  - sections by what a person gets (Your AI does the work, Agents, Apps, Privacy and security, For
    operators, and so on), one bullet per change, the `highlight` entries first;
  - **Upgrade notes**, from these sources: the `engines.node` difference between the two tags'
    `aimeat/package.json`; commits marked breaking (`git log --format=%s vPREV..vX.Y.Z | grep -E '^[a-z]+(\([^)]*\))?!:'`);
    a new check or refusal that is on by default (read its default in the code, and name the setting
    with the value it really takes); a removed feature. End the section with the line that migrations
    run by themselves at start.
  - the closing line: the full list in English, Finnish and Spanish at https://aimeat.io/v1/changelog.
- **A missed release.** When a `v` tag has no GitHub release, write the notes the same way from that
  tag's `changelog.json`, and pass `--latest` only when it is the newest `v` tag.

## aimeat-crewai release

The package has its own version line. The node's schema wins on any difference, so when the node's
agent-facing surface changed, the package is updated first (CLAUDE.md, the three parts).

1. Raise `version` in `python/aimeat-crewai/pyproject.toml` and add its section to
   `python/aimeat-crewai/CHANGELOG.md`.
2. Run `uv lock` in `python/aimeat-crewai/`, so `uv.lock` names the new version. On 0.44.0 the lock
   was left behind and needed a commit of its own.
3. Land it with `pnpm ready`. `python-aimeat-crewai.yml` and `ci.yml` must be green on that commit.
4. After Jouni's yes, tag `aimeat-crewai-vX.Y.Z` on that commit and push the tag. Read the
   `publish-aimeat-crewai.yml` run to its end.

## Desktop release

1. Raise the version in the four files of the table, the same number in each.
2. Land it with `pnpm ready`. `ci.yml`, `e2e-full.yml` and `desktop-check.yml` must be green.
3. After Jouni's yes, tag `desktop-vX.Y.Z` and push the tag. Read the `release-desktop.yml` run to
   its end. It writes the release `desktop-vX.Y.Z` and its notes itself.
4. Check that `desktop-latest` serves the new version: its `latest.json` asset names it.

## The audit

Run it after every release, and when Jouni asks whether everything is up to date. Each row is a
command and the answer it must give. Report the rows that fail, with the URL where it shows.

| What | Command | Must be |
|---|---|---|
| Node manifests agree | `node -p "[require('./package.json').version, require('./aimeat/package.json').version, require('./server.json').version]"` and `info.version` in `openapi.yaml` | one version |
| npm | `npm view aimeat dist-tags.latest` | the newest `v` tag; it may lag `aimeat/package.json` only between the bump and Jouni's publish |
| GitHub Latest | `gh api repos/miikkij/aimeat-protocol/releases/latest -q .tag_name` | the newest `v` tag (`git tag -l 'v*' --sort=-v:refname`) |
| No drafts | `gh release list --limit 100 --json name,isDraft -q '.[]\|select(.isDraft)'` | nothing; a draft shows at the top of the Releases page to the owner only |
| `v` tags with a release | `comm -23 <(git tag -l 'v*' \| sort) <(gh release list --limit 200 --json tagName -q '.[].tagName' \| sort)` | nothing |
| MCP registry | `curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=io.aimeat/aimeat"`, the entry with `isLatest: true` | the version in `server.json` at the newest `v` tag |
| PyPI | `curl -s https://pypi.org/pypi/aimeat-crewai/json`, field `info.version` | the newest `aimeat-crewai-v` tag and `pyproject.toml` |
| Desktop | `git tag -l 'desktop-v*' --sort=-v:refname \| head -1`, `tauri.conf.json` `version`, and the `version` in the `latest.json` asset of `desktop-latest` | one version; a manifest ahead of the tag means a desktop release is due, and that is Jouni's decision |
| Publish workflows | `gh run list --workflow <file> --limit 3` for the three tag workflows | the run of the newest tag is `success` |
| Security tab | `gh api 'repos/miikkij/aimeat-protocol/code-scanning/alerts?state=open' -q length`, and the same for `dependabot/alerts` | 0; an open alert goes to the board, and is fixed under its own claim |

**Do not read PyPI with `pip index versions`.** It answers from a cache: on 2026-12-20 it gave 0.36.0
while PyPI served 0.44.0.

**Every `v` tag has a release.** The old tags without one (`v1.9.1-pre-safe-connect`, `v3.12.0`) and
the two marker tags were deleted on 2026-12-20 (Jouni, 2026-12-20). A tag is deleted only on Jouni's
decision.

The README badges for npm and PyPI read the registries, so they need no edit. The "Supported
Versions" section of `.github/SECURITY.md` names "the newest release" and needs no edit either.
