# Posting a review (`--comment`)

Posting is visible to everyone on the PR and can't be taken back cleanly. Post only when the user
asked for it: `--comment` in the request, or an explicit yes when you offered after the report. The
scripts take the diff from the repository, so posting still works after the worktrees are gone.

Use only a validated report for a PR. A branch with a different tip or a range stays local.

1. Check for an earlier pr-panel review on the PR:
   `gh api --paginate repos/<repo>/pulls/<pr>/reviews --jq '.[] | select(.body | startswith("<!-- pr-panel -->")) | .html_url'`.
   If there is one and this run is a follow-up to it (`previous.json` names that review), post the
   follow-up. Otherwise say so and ask before posting another, since its comments would be repeated.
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
   Report the URL it prints. It records the review's ID in `<run_dir>/posted.json` (so does a
   successful `--edit`), which tells the next follow-up which run posted the review.

What goes where:

- **Inline**, on the changed line: confirmed must-fix findings as `issue (blocking)` and confirmed
  should-fix findings as `issue (non-blocking)` (Conventional Comments labels). A should-fix is a
  real problem the author is expected to fix; it just doesn't hold the merge. Each comment starts
  with `<!-- pr-panel: <id> -->`.
- **Review body, visible:** a short header (the verdict, the non-zero counts and where each sits,
  the reviewed commit, and any lane that didn't run), then any confirmed must-fix or should-fix whose
  line isn't in the diff's hunks, since GitHub refuses a whole review when one comment points outside
  the diff. No summary of the PR: its author already knows what it does.
- **Review body, one collapsed section** labelled with what it holds (for example "1 question · 2
  nitpicks · 2 pre-existing · strengths"): questions (plausible findings, labelled `question (possible
  <severity>)` with what's unsettled), nits, pre-existing findings and strengths.

In a follow-up, the header adds a "Since the last review" line (fixed, no longer applies, still
open, new), the body lists resolved findings with links to their earlier comments, and a still-open
finding that already has a posted comment is listed under "Still open from the last review" with a
link to it, never posted again. Only new findings get new inline comments. Nothing replies in, or
resolves, the earlier threads.

Findings in the body use the inline comments' form: label, title and location, failure scenario,
evidence and fix. Rows, harm, intent checks, the summary, rejected findings and the lanes table stay
in the local `report.md`, which the user reads before deciding to post.

## Updating a review already posted

To replace an earlier pr-panel review instead of posting a second one, with the user's go-ahead:
dry-run `node <skill>/scripts/post.mjs <run_dir> --edit <review-id>`, show the user what changes,
then rerun it with `--send`. It applies the same checks as posting, except that the PR may have
moved on since: the edit rewrites a review of the reviewed commit, which stays accurate. It edits
only a pr-panel review posted on that commit, and matches each inline comment to its finding by
marker, file and the line it was posted on, so comments GitHub marks outdated still match.
It refuses when the inline findings no longer match the posted comments, because GitHub can't add
comments to a submitted review; in that case post a new review instead. If it stops partway, rerun
the same command to finish. The review ID is in the URL of the posted review (`#pullrequestreview-<id>`).

If `gh` isn't signed in, or the post fails, say so and leave the report file as the result. Don't
retry with a changed payload unless you know why it failed.
