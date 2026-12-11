# `scripts/`

Local developer utilities for the AIMEAT repo. Standalone and dependency-free: stdlib-only Python
(no `pip install`, no venv), plain Node scripts and two shell scripts.

| Script | What it does |
|---|---|
| `gen_image.py` | Generates an image in the AIMEAT house style and can upload it to AIMEAT storage |
| `upload_existing_image.py` | Uploads an image `gen_image.py` already made, without generating it again |
| `eval-skill.mjs` | Measures what a skill changes, with its eval suite (`pnpm eval:skill`) |
| `eval-skill-codex.mjs` | The Codex arm of `pnpm eval:skill`: the same suite through `codex exec` (`--codex`) |
| `git-commit.sh` | Commits with a message read from a file, so no shell quoting touches it |
| `pack-connector.sh` | Builds the npm tarball that `npm publish` would send, without publishing it |

## `gen_image.py`: the AIMEAT image generator

Whenever an image is needed (an app icon, a banner, a hero graphic, an illustration, an og-image),
generate a proper **AIMEAT-quality** one instead of shipping a bland placeholder. The project skill
`aimeat-imagery` (`.claude/skills/aimeat-imagery/SKILL.md`) is the rule: no stock, clip-art or
placeholder art, ever. Python is not on PATH on the developer's machine, so run the script with
`uv run python scripts/gen_image.py …`.

It renders a text description via an OpenRouter image model, applies the AIMEAT house style
(bright, warm and light: a light airy ground, a palette led by coral-red `#E8564A`, darks kept to
outlines and type and never used as the background; `HOUSE_STYLE` in the script is the source), and
saves the result under
`genimages/<subfolder>/` (gitignored). Optionally it uploads the image public to AIMEAT storage so
apps can reference it by URL.

Lineage: adapted from crewfive's `ec_image_gen.py` / `lingua_image_gen.py` (same OpenRouter
unified-image API, BFL moderation retry, and AIMEAT presigned-upload logic), generalised into a
reusable "give me a picture of X, put it here" tool.

### Setup

```bash
cp scripts/.env.example scripts/.env
# then edit scripts/.env and set OPENROUTER_API_KEY (+ optionally IMAGE_MODEL)
```

`scripts/.env` is **gitignored**: it holds secrets, never commit it. The generator's capability is
**inactive until `OPENROUTER_API_KEY` is set**; with no key it exits with a clear message rather
than producing anything.

`scripts/.env` keys:

| Key | Required | Purpose |
|-----|----------|---------|
| `OPENROUTER_API_KEY` | yes | Image generation. Get one at <https://openrouter.ai/keys>. |
| `IMAGE_MODEL` | no | The model to use. Unset → tries a built-in candidate list (flux.2-pro → gemini-2.5-flash-image → seedream-4.5). |
| `AIMEAT_APP_LOGIN_USER` / `AIMEAT_APP_LOGIN_PASSWORD` | only for `--upload` | Owner login; uploaded files land under this owner's GHII. |
| `AIMEAT_BASE` | no | Default `https://aimeat.io`. |
| `AIMEAT_NODE_ID` | no | GHII fallback suffix, default `aimeat-finland-001-genesis`. |

### Usage

Run from the **repo root**:

```bash
# single image → genimages/icons/agent-badge.png
uv run python scripts/gen_image.py --out icons/agent-badge "a glowing AI agent badge, coral-red accent"

# wide banner (falls back to 1024x1024 if the model rejects the size)
uv run python scripts/gen_image.py --out banners/hero --size 1344x576 "wide hero banner for the CADENCE CRM app"

# skip the house style for a specific look
uv run python scripts/gen_image.py --out misc/thing --no-style "a photorealistic ..."

# generate AND upload public to AIMEAT storage → prints the /v1/pub URL, logs it to the manifest
uv run python scripts/gen_image.py --out app/logo --upload "the DROP app logo, minimal geometric mark"

# batch: one 'relative/path=prompt' per line
uv run python scripts/gen_image.py --file scripts/my-images.txt
```

### Flags

| Flag | Meaning |
|------|---------|
| `--out PATH` | Relative path under `genimages/`, **no extension** (e.g. `icons/agent-badge`). The subfolder is yours to choose: pick it by where the image is headed. Required with a positional prompt. |
| `--file FILE` | Batch file, one `relative/path=prompt` per line (`#` comments allowed). |
| `--size` | Preferred size (default `1024x1024`); non-square sizes fall back to `1024x1024` automatically. |
| `--model` | Force one OpenRouter model id (overrides `IMAGE_MODEL`). |
| `--no-style` | Skip the AIMEAT house-style prefix. |
| `--upload` | Also upload public to AIMEAT storage and record it in the manifest. |
| `--key` | Storage key for `--upload` (default `gen.img.<slug of out path>`). Single image only. |

### Where images go

- **Local:** `genimages/<--out>.<ext>` (png/jpg/webp per what the model returns). The whole
  `genimages/` tree is gitignored: it is a scratch area, not committed.
- **Into the project:** copy the file you want into its real home (`public/`, an app bundle,
  `aimeat-desktop/.../icons`, …). Those tracked locations are committed as normal.
- **For apps:** `--upload` PUTs the image to AIMEAT storage as a public file and prints a
  `https://aimeat.io/v1/pub/<ghii>/<key>` URL the app can reference directly.

### The upload manifest: `genimages/uploads.json`

Every `--upload` appends a record so a later session knows exactly what exists, where it lives, and
how to reference it. **Read it before regenerating**, so an already-uploaded image is reused instead
of paid for twice.

```json
[
  {
    "out": "app/logo",
    "local": "genimages/app/logo.png",
    "storage_key": "gen.img.app-logo",
    "url": "https://aimeat.io/v1/pub/alice%40aimeat-finland-001-genesis/gen.img.app-logo",
    "account": "alice@aimeat-finland-001-genesis",
    "model": "black-forest-labs/flux.2-pro",
    "size": "1024x1024",
    "mime": "image/png",
    "bytes": 128374,
    "prompt": "the DROP app logo, minimal geometric mark",
    "uploaded_at": "2026-07-19T14:22:03Z"
  }
]
```

### Cost

OpenRouter bills per image at generation time (FLUX.2 Pro has roughly a `$0.03` floor per image;
Gemini flash-image is cheaper). Each run prints the billed cost reported by OpenRouter. Generate
deliberately, not in bulk-speculation.

## `upload_existing_image.py`: upload an image you already have

`gen_image.py` uploads only as part of a generation run. This script uploads a file that is already
under `genimages/`, with the same owner login, presigned upload and manifest record, so nobody pays
to generate a picture again only to upload it.

```bash
uv run python scripts/upload_existing_image.py odps/hero
uv run python scripts/upload_existing_image.py odps/hero --key gen.img.odps-hero
```

It prints the public `/v1/pub/` URL. It reads `scripts/.env` and needs
`AIMEAT_APP_LOGIN_USER` and `AIMEAT_APP_LOGIN_PASSWORD`.

## `eval-skill.mjs`: measure what a skill changes

Runs a skill's eval suite from `.claude/evals/<skill>/` with `claude plugin eval`: every case
several times with the skill and without it, then the score in each arm and the difference.

```bash
pnpm eval:skill aimeat-writing --model opus --max-cost-usd 5
pnpm eval:skill aimeat-writing --case finnish-ui-copy --runs 1 --ablation none   # one cheap look
```

The skill stays where sessions load it. Each run copies `.claude/skills/<skill>/` and the suite
into a throwaway plugin in the temp directory, runs the eval there, copies the results to
`.claude/evals/<skill>/results/<timestamp>/` (gitignored, with `report.html`) and deletes the
temp copy. Any `claude plugin eval` option passes through; the report stays local unless you pass
`--publish-report`.

Written and measured with Claude Code 2.1.270 on the PATH (`claude --version`). The runs use your own
login and count against your plan; set `--max-cost-usd`. The first `aimeat-writing` run cost
$1.13 on Sonnet and $3.11 on Opus for three cases, three runs, two arms. This project runs model
evaluations on Opus only. When to run it and how to read the result: `.claude/rules/skills.md`.

`--codex` runs the same suite through `codex exec` in place of `claude plugin eval`
(`eval-skill-codex.mjs`): each case with the skill and without it, scored by the suite's own
graders. Each run gets a temporary Codex home with a copy of your Codex sign-in and none of your
own skills, plugins or `AGENTS.md`, so the baseline is Codex with its built-in skills only. The
results go to `.claude/evals/<skill>/results/<timestamp>-codex/`.

```bash
pnpm eval:skill aimeat-writing --codex --runs 3
```

## `git-commit.sh`: a multi-line commit message from a file

```bash
bash scripts/git-commit.sh <message-file> [git commit args…]
```

It runs `git commit -F <file>`. A multi-line message given as a shell argument has to survive
whichever shell runs it, and this repository is used from both PowerShell and Bash, whose multi-line
string syntaxes differ. A message written to a file and passed by path needs no quoting at all. The
`commit-msg` hook checks the result either way. A one-line message can still use `-m`.

## `pack-connector.sh`: the npm tarball, without publishing

```bash
bash scripts/pack-connector.sh              # build and pack, print the path
bash scripts/pack-connector.sh --verify     # and check what is inside it
```

It builds `aimeat/` first and then runs `pnpm pack`, which uses the same `files` list as
`npm publish`. The result is written to `dist-pack/`. Use it to try a connector fix on real machines
before a version number is spent on it: a version published to npm cannot be taken back.
