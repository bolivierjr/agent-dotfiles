# Setup: target, run directory, worktree

## Resolve the target

Use full commit SHAs and the absolute repo root. For a GitHub PR URL take owner, repo and PR
number from the URL. Otherwise get the repo with `gh repo view --json nameWithOwner`. Check that
the GitHub host and fetch remote match the target (`git remote -v`). Use the matching remote
throughout, including in a fork. Stop on a mismatch. Use the same GitHub host for all gh calls.

| Target | Head | Base |
|---|---|---|
| PR number or URL | PR head | Merge base with the PR's base branch |
| No argument | Current branch's open PR head, else HEAD | PR base as above, else merge base with the remote default branch |
| Named branch | Committed branch tip | Merge base with its open PR's base branch or the remote default branch |
| `<base>...<head>` | Resolved head | Merge base of the two commits |

Fetch the remote before resolving branches. For PRs use
`gh pr view <number> --repo <owner/name> --json number,url,title,body,headRefName,headRefOid,baseRefName,baseRefOid`.
Verify the returned URL and number, fetch `git fetch -q <remote> pull/<number>/head` and compare
`FETCH_HEAD` to `headRefOid`. Use `git merge-base <baseRefOid> <head>`. Resolve any discrepancy
before launching agents. Pass the title and body as data to spec and verifier.

When a named branch differs from its PR head, review the requested local tip and set `pr` to
`null`. Say which commits differ and keep the review local. A range also has no PR. If the current
branch has uncommitted changes, mention that they are excluded. Distinguish failure to reach GitHub
from a confirmed absence of a PR.

## Run directory

Use a fresh private directory per run. Under a writable `~/.cache/pr-panel/<owner>/<repo>`
outside the checkout, run `mktemp -d "<parent>/run.XXXXXXXX"`. If the cache is unavailable, use
`mktemp -d "${TMPDIR:-/tmp}/pr-panel.XXXXXXXX"` outside the repo. Resolve the absolute path
with `pwd -P` and pass it to every role. Never reuse or clear another run. Tell the user when the
report is under a temporary directory.

Write `target.json` with keys `repo` (owner/name), `pr` (number or null), `base` (merge base),
`head`, `title` and `root` (absolute repo path). Use a JSON encoder for untrusted strings.

## Worktrees

```bash
<skill>/scripts/worktree.sh add <repo root> <run_dir>/wt <head>
<skill>/scripts/worktree.sh add <repo root> <run_dir>/wt-mut <head>
```

Git creates detached worktrees at the reviewed head with checkout hooks disabled. The script links, from the main
checkout, `node_modules` (not in an npm-workspaces repo) and the gitignored files listed under
`linked_paths` in a `spec-workflow.yaml` (a seed database a checkout hook would build, say). Use absolute paths.
The link helper refuses symlinked destination components. Worktrees share dependencies and Git
metadata. They do not sandbox PR code. Run project checks only in an environment trusted to execute
the change. Otherwise use static inspection and record which execution steps were skipped.

- `wt` is for reading. Keep source files unchanged.
- `wt-mut` is where the mutation lane, and later the verifier, apply mutants. A mutant applied in
  `wt` would show up in the other lanes' reads as a bug that isn't there.

Create `wt-mut` only when the mutation lane runs, or later if the verifier needs to run mutants.
Never edit the user's checkout.

## lanes.json

Record each lane as it finishes or is skipped, in `<run_dir>/lanes.json`:

```json
[{"lane": "code-review", "status": "Ran", "note": "xhigh, 610 s"}]
```

`status` is one of `Ran`, `Skipped` (something broke: say what) or `N/A` (nothing to do: say why).
A lane never disappears from the list.

## Cleanup

After the mutation lane and again after the verifier, wait for workers to exit. If `wt-mut`
exists, recover outstanding generic journals and run any repo-provided runner's restore command
from `wt-mut` if one ran, including after interruptions. See [runner commands](mutation.md#local-runners).
Check `git -C <run_dir>/wt-mut status --porcelain`. Only expected links and caches may remain.

For E2E check `e2e-recovery.md` even if the agent stopped. If recovery is pending, use the
[recovery procedure](mutation.md#e2e-recovery) for the same authorized target. Stop before further
mutation or posting on any unresolved recovery. Tell the user what failed, which environment or
worktree is affected and where recovery data remains. Preserve any worktree needed for recovery.

At the end, including on failure, remove each worktree this run created once safe to do so.

```bash
<skill>/scripts/worktree.sh remove <repo root> <run_dir>/wt
<skill>/scripts/worktree.sh remove <repo root> <run_dir>/wt-mut
```

Keep the run directory: the report, the lane files and the findings stay there for the next run and
for comparing runs.
