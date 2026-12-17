# Posting a review (`--comment`)

Posting is visible to everyone on the PR and can't be taken back cleanly. Post only when the user
asked for it: `--comment` in the request, or an explicit yes when you offered after the report. The
scripts take the diff from the repository, so posting still works after the worktrees are gone.

Use only a validated report for a PR. A branch with a different tip or a range stays local.

1. Check for an earlier pr-panel review on the PR:
   `gh api --paginate repos/<repo>/pulls/<pr>/reviews --jq '.[] | select(.body | startswith("# pr-panel review")) | .html_url'`.
   If there is one, say so and ask before posting another. There is no cross-run dedup, so every
   comment would be posted again.
2. Dry run: `node <skill>/scripts/post.mjs <run_dir>`. It reruns validation in memory,
   refuses flagged findings or stale inputs and output, and refuses a review that cites run files
   (`lane-*.md`, `mutants*.json`, `findings*.json`, `verifier-repro/`) or the run directory, since PR
   readers can't open them. For that refusal, send the named findings back to the verifier to reword
   with repo `path:line`, commands and results, fix any lane notes in `lanes.json` yourself, and rerun
   `findings.mjs`. Otherwise it writes `review-payload.json` and prints the inline comments it would
   post.
3. Post: `node <skill>/scripts/post.mjs <run_dir> --send`. It repeats validation, fetches the current
   PR and checks repo, number, head and merge base. A mismatch or unavailable commit stops the
   post. If the base tip moved, fetch the target remote to check the merge base again. If the diff
   changed, keep the report local and review the updated target before posting.
   It submits one review with event `COMMENT` (never approve or request changes), with the body and
   inline comments described below.
   Report the URL it prints.

What goes where:

- **Inline**, on the changed line: confirmed must-fix findings as `issue (blocking)` and confirmed
  should-fix findings as `issue (non-blocking)` (Conventional Comments labels). A should-fix is a
  real problem the author is expected to fix; it just doesn't hold the merge. Each comment starts
  with `<!-- pr-panel: <id> -->`.
- **Review body, visible:** the title, verdict line and summary, then any confirmed must-fix or
  should-fix whose line isn't in the diff's hunks, since GitHub refuses a whole review when one
  comment points outside the diff.
- **Review body, one collapsed section** ("Other findings and run details"): questions (plausible
  findings of any severity), nits, pre-existing findings, rejected findings, strengths and the lanes
  table.

The local `report.md` keeps the full report; only the posted review is arranged this way.

If `gh` isn't signed in, or the post fails, say so and leave the report file as the result. Don't
retry with a changed payload unless you know why it failed.
