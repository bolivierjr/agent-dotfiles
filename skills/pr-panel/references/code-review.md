# Lane 1: built-in code-review, headless

Run Claude Code's built-in `code-review` skill as a separate headless session started inside the
worktree. Its working directory is the PR head, so it loads the PR head's CLAUDE.md, and it runs
alongside the other lanes.

```bash
cd "<run_dir>/wt" && claude -p "/code-review <level> <base>...<head>" \
  --setting-sources project \
  --settings '{"disableAllHooks":true,"autoMemoryEnabled":false}' \
  --strict-mcp-config \
  --permission-mode dontAsk \
  --allowedTools "Read Grep Glob Bash(git show:*) Bash(git diff:*) Bash(git log:*) Bash(git blame:*) Bash(git grep:*) Bash(git rev-parse:*) Bash(git ls-files:*) Bash(git cat-file:*) Bash(git merge-base:*) Bash(grep:*) Bash(cat:*) Bash(head:*) Bash(tail:*) Bash(ls:*) Bash(wc:*)" \
  --disallowedTools "Bash(git * --output*) Bash(git * -O*) Bash(git * --open-files-in-pager*) Bash(git * --ext-diff*) Bash(git * --textconv*)" \
  --no-session-persistence \
  --max-budget-usd 100 \
  < /dev/null > "<run_dir>/lane-code-review.md" 2> "<run_dir>/lane-code-review.err"
```

- Use the host's background process tools in SKILL.md. Set a 2-hour deadline, stop the process
  on timeout and wait for it to finish before worktree removal. A missing Claude CLI skips this lane.
- The cap and the deadline are ceilings for a run that goes wrong, not estimates: a large PR (over
  40 files) can take much longer than a small one and still finish well inside them. A run that hits
  either is marked `Skipped`, and the rest of the panel still reports.
- `<level>` is `xhigh` unless the user passed `--level`. Always pass a level: with none, the skill
  reuses whatever level was last typed.
- The flags narrow the tools available to the CLI. These observations are for the version below.
  They do not sandbox an untrusted checkout.
  - `--setting-sources project` loads the PR head's CLAUDE.md, which code-review's conventions angle
    needs, and leaves out the user's settings. With user settings loaded, the user's own allow rules
    (for example `Bash(git:*)`) are merged in, and `git commit` or `git push` would run. With no
    sources at all, CLAUDE.md doesn't load either. A PR's own `.claude/settings.json` was tested: its
    allow rules, `bypassPermissions` and hooks did not take effect under these flags.
  - Hooks off, because SessionStart hooks would otherwise run in the worktree. Auto-memory off, so
    the user's memory index doesn't reach the review. No MCP servers.
  - The allowlist targets read-only commands. `sed`,
    `find` and `rg` are left out because `sed -i`, `find -delete` and `rg --pre` write or execute;
    Read, Grep and Glob cover them. The denied git flags write files (`--output`) or run commands
    (`grep -O`, external diff, textconv). No `gh`, so it can't post. No `--fix` or `--comment`.
- Don't add `--json-schema`. The output is prose and the verifier reads prose. Forcing a schema on
  the built-in skill could change how it reports.
- Don't use `--bare`. It turns off OAuth sign-in and CLAUDE.md discovery.

## Reading the result

The file holds the skill's final message: either prose (a numbered list) or a JSON array, varying
between runs. Each finding has a file:line, the problem and a failure scenario, sometimes tagged
`Security` or `Nit`. Leave both formats to the verifier. It treats each item as a suspicion.

Record the lane in `lanes.json`:

- `Ran`: exit 0 and a non-empty output. Note the level and the time taken.
- `Skipped`: a non-zero exit, an empty output, or a timeout. Summarize the diagnostic
  in the note without exposing secrets. Never fall back to reviewing the diff yourself under this lane's name.

## Known behaviour (Claude Code 2.1.350, 2026-12-16)

At `xhigh`, a 15-file PR took about 10 minutes. It ran one forked agent, with all its
angles worked inside it and no subagents. It read the target with `git show <sha>:<path>`. If a
Claude Code upgrade changes this, re-check it on a small PR before trusting a run.
