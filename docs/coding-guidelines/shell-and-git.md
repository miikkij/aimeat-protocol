# Passing text through a shell, and committing

This machine has two shells. PowerShell is primary on Windows; Bash sits beside it. Their
multi-line string syntaxes are not the same, and nothing warns you when you use one in the other:
the wrong syntax is usually valid *characters*, so the command succeeds and the text is wrong.

That is not hypothetical. Seven commits in this repo's history end with a stray `@`, and three of
them (2026-08-13) also have it as their first line, so `git log --oneline` shows
`@ feat(agents): …` instead of the subject. The cause was one line:

```bash
git commit -m @'
feat(agents): …
'@
```

`@'…'@` is a PowerShell here-string. In Bash it is the character `@`, a quoted string, and another
`@`. Git accepted the message, the pre-commit hook passed, the push worked. A pushed subject line
can only be corrected by rewriting history, so the damage is permanent.

## The rule

**A multi-line string is never a shell argument.** Write it to a file and pass the path.

| You want to | Do this |
|---|---|
| Commit with a message longer than one line | Write the message to a file, then `bash scripts/git-commit.sh <file>` |
| Commit with a one-line message | `git commit -m "…"` is fine: one line, one pair of quotes, no here-string |
| Write a file with any content | Use the editor / file-writing tool, never `echo`, `cat <<EOF` or `python -c` |
| Change part of an existing file | Use the editing tool, never `sed -i`, `perl -pi` or a rewrite-in-place script |
| Read or search a file | The shell is the right tool: `cat`, `head`, `sed -n`, `grep`, `find` |
| Send a request body | `curl --data-binary @file` (also the only way UTF-8 survives on Windows) |

The reading half and the writing half are not the same question. Reading through the shell is
cheap and reversible; `sed -n '40,80p'` that lands on the wrong lines shows you the wrong lines and
you notice. Writing through it is neither. `sed -i` with a pattern that matches twice edits both,
matches zero times and edits nothing, or matches inside a string literal, and all three exit 0.
The editing tool refuses when its anchor is not unique or not found, which converts the same
mistake into a message on the spot.

An assistant working here may be told by its own harness to prefer the shell for edits, because in
bypass-permissions mode Bash prompts less. That instruction also says to fall back to a dedicated
tool when the shell cannot do the job. On a source file in this repo it cannot, for the reasons
above, and the fallback is the default rather than the exception.

A bulk edit across many files is the one case that earns a script, and the rules for writing one are
in *Rewriting a file instead of editing it* below.

`scripts/git-commit.sh` exists so the message never touches a shell's quoting rules:

```bash
bash scripts/git-commit.sh /tmp/msg.txt          # any extra git args pass through
bash scripts/git-commit.sh /tmp/msg.txt --amend
```

## The gate

`.githooks/commit-msg` runs `pnpm check:commit-msg` on the message git is about to commit from,
after every quoting layer has had its say. It fires however the commit was made: a script, an IDE,
an assistant, either shell. It refuses:

- a first line that is nothing but shell quoting (`@`, `'@`, `"`, `EOF`, a lone backslash)
- a last line of the same kind, which is the closing half of the same mistake
- a non-blank line 2, which is what glues a body onto the subject
- an empty message, and the `Co-Authored-By` trailer this project does not use
- for an agent session's commit only (`CLAUDECODE=1` or `AIMEAT_SESSION` set): a subject over 72 characters, a body over
  600, and a line that says who approved or asked for the change

The same hook then runs `node scripts/check-private-terms.mjs --commit`, which refuses a message that
names a term from the private-terms list (the organisation-node names this public repository must not
contain; the list sits in git's common directory, never in the tree).

For a commit from VS Code or a terminal it is structural, not stylistic. It does not judge tone,
length (below a runaway threshold), mood or wording: a gate that refuses the repo's own history gets
bypassed, and then it protects nothing. The first version of this one rejected a real 131-character
subject and was corrected.

For a commit made by an agent session (`CLAUDECODE=1` or `AIMEAT_SESSION` set) it also holds the three rules under "How long, and what
stays out" below (since 2026-11-11). The 72-character subject had been a written rule since
2026-09-27, and 230 of the 300 subjects written after it were longer.

The validator is a pure function (`lintCommitMessage`) with unit tests in
`test/unit/commit-msg.test.ts`, so a new rule can be argued about against real examples.

## The words in a commit message

A commit message is read by developers who do not know this project, often years later, so it
uses the terms the software industry already uses. Name the thing: endpoint, route, handler, MCP
tool, CLI command, function, module, migration, memory key, table, test suite, request, response.
Ruled by the developer on 2026-09-27, after `git log` of 300 commits showed "door" 256 times,
"hand" 27 times and "road" 12 times.

Do not use metaphors for software parts. The ones this history used, and what to write instead:

| Do not write | Write |
|---|---|
| door | endpoint, route, MCP tool, or interface, whichever it is |
| road, way in | code path, request path |
| hand (whose hand wrote it) | author, caller, writer |
| surface (of a tool) | interface; for MCP: the node MCP server, the connector, the CLI |
| floor | shared environment, the parallel sessions |
| the house | the operator, this server |

This is a writing rule and no hook checks it: some of these words are sometimes the correct word
(a Lifecycle Central screen is named a door, a surface can be a real screen), so a word list would
refuse correct messages.

Write the subject in the Conventional Commits form the history uses (`fix(scope): what changed`),
in the imperative or as a plain statement, and say in the body why the change exists and what it
costs.

## How long, and what stays out

Ruled by the developer on 2026-11-11. The bodies on `main` had grown to between 1,000 and 3,400
characters, and three of the last 200 quoted his one-word approval of the work.

A commit made by an agent session (`CLAUDECODE=1` or `AIMEAT_SESSION` set) has:

- **a subject of at most 72 characters**, which names the one thing that changed;
- **a body of at most 600 characters**, trailers not counted, which says why the change exists;
- **no line that says who approved or asked for the change**, and no quote of the developer. The
  wish or the decision record holds that. A `Wish: <id>` trailer is the pointer.

These stay out of the body, and each has a home:

| Not in the commit message | Where it goes |
|---|---|
| Test results, suite totals, "red first, green now" | the report to the developer |
| How and where the defect was found | the incident or the Platform Development Notes document |
| One bullet per changed file or function | nowhere; the diff shows it |
| Who approved, and in which words | the wish or the decision record |
| What was left undone | nothing is left; see CLAUDE.md, "A fix covers the whole defect" |

`pnpm check:commit-msg` refuses a session's message that breaks one of the three rules. A subject
git wrote by itself (`Merge …`, `Revert "…"`, `fixup! …`) is not measured. A commit from VS Code or
a terminal is not held to them.

## Line length

**Do not hard-wrap the body.** Write each paragraph as one line and put a blank line between
paragraphs. Hard-wrap only text whose layout matters: a list, code, a stack trace, the trailers.
**Keep the subject at 72 characters or fewer.**

Why, checked on 2026-09-27:

- The 72-column wrap was made for two things this repo does not use: an 80-column terminal, where
  `git log` indents the body by 4 columns, and patches sent as email with `git format-patch`, where
  replies add `> ` quote marks
  ([Tim Pope, 2008](https://tbaggery.com/2008/04/19/a-note-about-git-commit-messages.html)). Git's
  own manual asks only for a short subject, a blank line and the body, and says nothing about
  wrapping ([git-commit](https://git-scm.com/docs/git-commit), DISCUSSION).
- A long line no longer runs off the terminal: Git 2.1 (2014) removed the `S` option from the
  `less` defaults, so the pager wraps it
  ([release notes](https://github.com/git/git/blob/master/Documentation/RelNotes/2.1.0.adoc)).
- VS Code's hover (since April 2025) and GitLens (since 2026) render a commit message as Markdown and
  turn every newline into a break, so a body wrapped by hand shows as a column of short, ragged lines
  in a narrow panel ([vscode#245779](https://github.com/microsoft/vscode/pull/245779),
  [gitlens#5097](https://github.com/gitkraken/vscode-gitlens/issues/5097)).
- The subject is the part that is still cut: `git log --oneline`, commit lists, and GitHub, which
  cuts a pull request title made from a subject longer than 72 characters
  ([discussion](https://github.com/orgs/community/discussions/12450)).
- No source says hard wraps help an AI reader. For a model a newline inside a paragraph is one more
  token and does not change the meaning.

Wrap the body at 72 again only if patches start to travel by email.

## Why both

The script removes the failure. The hook catches it when someone does not use the script, which
will happen, because the shell is right there and `-m` is shorter. Neither alone is enough: a
convenience nobody is obliged to use is not a control, and a gate without an easy correct path
teaches people to work around it.

# Rewriting a file instead of editing it

Same family, different tool. `pathlib.Path.write_text` on Windows translates every newline to a
carriage return plus newline, so a Python one-liner that reads a file, changes one line and writes
it back changes every line in it.
On 2026-08-14 a 71-line change was committed as 1388 insertions and 1319 deletions, and a 394-line
change as 31,678. The content was right in all of them. Nobody can review that.

**This can no longer reach the repository.** `.gitattributes` declares `* text=auto eol=lf`, so git
normalises on `git add` whatever the file looks like on disk: a tool that writes CRLF produces no
diff at all. The repo was normalised in one commit on 2026-08-14 (599 files, 158,498 lines, zero
content changes), and that revision is listed in `.git-blame-ignore-revs` so it does not shadow
`git blame`.

Two exceptions are declared rather than detected: `*.bat` and `*.cmd` stay CRLF because Windows
shells want them that way, and the binary extensions are named explicitly instead of trusting a
heuristic, because a false "text" guess corrupts a file on checkout.

**Still prefer the editor tool for edits.** The endings are handled now, but a script that rewrites
a whole file still risks everything else about it, and `write_bytes(read_bytes()...)` costs nothing:

```python
p.write_bytes(p.read_bytes().replace(b'old', b'new'))
```

## Many sessions, one main

Up to eight Claude Code sessions, several machines and more than one account commit to this
repo, and every commit has the same author. On 2026-09-04 that meant the commit that stopped
main from booting could only be attributed by content and time, after three sessions had been
asked in turn. Three hooks and two variables answer it; the ritual around them is skill
`aimeat-dev-session` on the node.

The two variables and the one-worktree rule are for maintainer sessions: the Claude Code sessions
that work on this repo, and any other agent session that sets `AIMEAT_SESSION`. A contributor committing from VS Code or a terminal is never asked for
them. `check:imports-tracked` and the `pre-push` checks apply to every commit.

- **`AIMEAT_SESSION=cc-<owner>-<tag>`** in the shell a session commits from. The
  `prepare-commit-msg` hook stamps `Session: <name>` as a trailer on every commit; the same name
  is on the session's claim record. In a Claude Code session (`CLAUDECODE=1`) a missing variable
  REFUSES the commit. Any agent that sets it is held to the session rules (72/600, a named reason
  on a red CI, a refusal when the private-terms list is missing). A person committing from VS Code
  or a terminal sets neither and is never asked. A term found on the list refuses everybody.
- **`AIMEAT_PROJECT=aimeat-protocol`** beside it. The same hook stamps `Project: <name>` when the
  variable is set and the message has no `Project:` line yet. A missing `AIMEAT_PROJECT` refuses
  nothing; the commit only goes without the trailer.
- **`AIMEAT_WISH=<wish id>`**, the wish the session's claim names (2026-11-24). The same hook stamps
  `Wish: <id>` the same way, and Lifecycle Central's `delivery_ingest` ties the commit on main to
  that wish, so the wish's path from the ask to production can be read. A missing `AIMEAT_WISH`
  refuses nothing.
- **`check:imports-tracked`** (in `pnpm check:fast`, so in `pnpm ready` and CI, not in the pre-commit hook since the hook
  was slimmed on 2026-09-05) refuses a tracked file whose relative import
  resolves to a file git does not track. It reads the index copy of a file with unstaged edits,
  so a peer's half-done work in a shared checkout is not this commit's problem, and an
  untracked importer is ignored until it is staged. c932f2f17 shipped without the two files it
  imported and passed every gate that read the worktree.
- **`pre-push`**, in order: refuses a push that includes a commit of a rewritten history
  (`check-rewritten-history.mjs`, roots in `aimeat/security/rewritten-history.txt`); refuses a
  pushed commit that names a private term (`check-private-terms.mjs --push`); fetches and refuses
  a push from behind `origin/main` (rebase first); refuses a push on top of a red CI on main
  without a named reason (`ci-state.mjs --push-check`: a `Red-CI:` trailer or
  `AIMEAT_RED_CI_REASON`; an agent session is refused, a person's push gets a warning, and a
  push from a green `pnpm ready` run goes on when only other sessions' commits made the red);
  lists, for a session, the commits about to go that have no `Session:` trailer; and runs
  `pnpm boot:smoke`, which imports the modules on the server's boot path and refuses when one
  throws at load.
- **One session, one worktree**, made by Claude Code (`claude --worktree cc-<owner>-<tag>`, or
  the `EnterWorktree` tool), whose `WorktreeCreate` hook (`.claude/hooks/worktree-create.sh`)
  runs the whole recipe. By hand it is
  `git worktree add --detach .worktrees/cc-<owner>-<tag> origin/main`, then `cd aimeat`,
  `pnpm install` and `pnpm test:env:init`: inside the repository under `.worktrees/`, detached at
  `origin/main`, never a branch and never a sibling directory. Then everything from there. In a shared checkout `git log origin/main..HEAD` shows a peer's
  commits, and a push would include them; stop and message the peer.
