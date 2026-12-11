# `aimeat/tools/` — developer tooling

Developer tools that run with `tsx`. None of them is loaded by the server at run time. Some are
clients of a running node; others are build and check scripts that `aimeat/package.json` runs and
that `pnpm gate` or the build depends on.

| Tool | What it is | Run with |
|------|------------|----------|
| [`synthtraces/`](synthtraces/) | Self-play harness that generates synthetic AIMEAT agent-session traces (its own README has the run details) | `pnpm exec tsx tools/synthtraces/src/run.ts` |
| [`dify-bridge/`](dify-bridge/) | Connects a Dify agent platform to a node | its README |
| [`aeb/`](aeb/) | The build-prompt acceleration benchmark: task protocol, tier scheme, specs and measured results | `pnpm aeb:prove` |
| [`perf-bench/`](perf-bench/) | Storage performance benchmark, one backend or both | `pnpm perf:bench`, `pnpm perf:bench:backends` |
| `build-atelier-looks.ts` | Writes `public/lib/aimeat-atelier/looks.css` from the look registry | `pnpm build:atelier-looks` |
| `build-atelier-parts.ts` | Reads the Atelier parts list out of the source; `--check` fails when the written list is stale | `pnpm build:atelier-parts`, `pnpm check:atelier-parts` |
| `build-lib-reference.ts` | Reads the reference of the libraries apps call beside the Atelier kit (sign-in, data, language, formats) out of their source into `src/services/builder/lib-reference.generated.ts`; `--check` fails when it is stale | `pnpm build:lib-reference`, `pnpm check:lib-reference` |
| `build-living-nodes.ts` | The same as `build-atelier-parts.ts` for the living-document node vocabulary | `pnpm build:living-nodes`, `pnpm check:living-nodes` |
| `atelier-check.ts` | Checks every Atelier look preset arithmetically | `pnpm check:atelier` |
| `theme-contrast.ts` | Checks the theme tokens against WCAG 2.1 contrast | `pnpm check:theme` |
| `odps-coverage.ts` | Reports which ODPS v4.2 fields the EXCHANGE projection fills | `pnpm exec tsx tools/odps-coverage.ts` |

SynthTraces, what it is for, how to run it, what to look at in its output and how to build a
dataset with it: [`synthtraces/README.md`](synthtraces/README.md).
