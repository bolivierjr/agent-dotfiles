# pr-panel

A deeper review of a GitHub PR than a single code-review pass. Six review lanes look at the change
from different angles, one verifier checks every finding against the code, and a script turns the
result into a verdict and a report. Nothing goes to GitHub unless you ask.

| Lane | Looks for |
|---|---|
| code-review | Bugs, using Claude Code's built-in code-review, run headless at the PR head |
| conventions | Breaks of the repository's own rules (CLAUDE.md, hard rules, style guides) |
| spec | Whether the PR does what its spec, ticket or description says, and keeps recorded decisions |
| docs | Docs and comments the change made wrong |
| simplicity | Code that is more complex than the change needs |
| mutation | Tests that wouldn't catch a real bug, by breaking code on purpose |

## Requirements

| Tool | Used for | Tested with |
|---|---|---|
| git | the review worktrees | 2.56 |
| [GitHub CLI](https://cli.github.com/) (`gh`), signed in with `gh auth login` | finding the PR, posting and editing reviews | 2.107 |
| Node.js 20.11 or newer | the scripts | 24 |
| [Claude Code](https://code.claude.com/) CLI (`claude`) | the code-review lane, also when the panel runs from Codex | 2.1.350 |
| Bash | the worktree script | 3.2 (macOS) |

Python 3 is needed only for the tests. A repository's own mutation runner, or ticket access such as
a Linear MCP, is used when present.

## Running it

```text
/pr-panel 4427                 # review PR 4427, report locally
/pr-panel 4427 --comment       # also post the review to the PR
/pr-panel                      # the current branch's PR, or the branch against the default branch
```

In Codex, use `$pr-panel` with the same arguments. Other options: `--no-mutate` skips the mutation
lane, `--e2e` also mutates against changed E2E specs (it asks which environment first), and `--level`
sets code-review's depth (`xhigh` by default). The panel only starts when you ask for it.

A run takes about 10 to 15 minutes; the code-review lane is the slowest. It works in two detached
worktrees at the PR head and never touches your checkout.

## What you get

In chat: the verdict, the title of each must-fix, and the path of the full report,
`~/.cache/pr-panel/<owner>/<repo>/run.<id>/report.md`. The report has everything, including
findings the verifier rejected and why.

| Verdict | Means |
|---|---|
| 🔴 needs work | at least one confirmed must-fix |
| 🟡 ship with fixes | a confirmed should-fix, or a possible must-fix the verifier couldn't settle |
| 🟢 ship | nothing that needs fixing |

Each finding is must-fix, should-fix, nit or pre-existing, and confirmed (proven) or a question
(plausible, unproven). [references/verifier.md](references/verifier.md) has the full rules.

## Posting to the PR

With `--comment`, or when you say yes after a run, pr-panel posts one comment-only review. It never
approves or requests changes.

- Confirmed must-fix (🔴) and should-fix (🟡) findings go inline on the changed lines.
- The main comment is short: the verdict and counts, any of those findings that couldn't go inline,
  and one collapsed section grouping questions, nitpicks, pre-existing findings and strengths.
- Each finding shows a one-to-two-sentence why and the fix, with the evidence folded beneath.

To update a review already posted, run `node scripts/post.mjs <run_dir> --edit <review-id>`, check
the dry run, then repeat it with `--send`. [references/posting.md](references/posting.md) has the
details.

## Follow-up reviews

Run `/pr-panel <PR>` again after new commits. It finds the earlier run, checks each earlier must-fix
and should-fix, and posts a follow-up that marks them fixed, still open or no longer applying. A
still-open finding links to its earlier comment instead of being posted again, so only new findings
get new inline comments. It doesn't reply in or resolve the old threads.

## Repo profiles

A profile at `profiles/private/<owner>-<repo>.md` gives the lanes what they can't discover in one
repository, such as a mutation runner, files to link into the worktrees, and that repository's eval
set. git ignores the folder because profiles name internal PRs and paths.
[profiles/README.md](profiles/README.md) has the format.

## Tests

```bash
bash evals/scripts.test.sh
```

It exercises every script with fixtures and a stand-in `gh`, and touches nothing else.
[evals/README.md](evals/README.md) describes the eval round that measures the panel itself.
