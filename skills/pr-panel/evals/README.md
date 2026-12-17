# Evaluating pr-panel

Re-run this set after changing a brief, a script or the rows, and after a Claude Code upgrade, since
the built-in code-review's recipes change between versions. Every case has an answer key that doesn't
come from a model's judgment.

## The cases

Each repository's cases live in its profile (`profiles/private/<owner>-<repo>.md`, see
[profiles](../profiles/README.md)), because they name that repository's PRs and code. A useful set
has three kinds:

- **Defects that got past review.** A bug found after merge, traced to the PR that introduced it.
  Review that PR at its pre-merge head. Pass means the defect appears as a confirmed must-fix or
  should-fix finding at or near its location.
- **Mutation fixtures.** A PR with known surviving mutants. Pass means the mutation lane finds them
  without being told where they are.
- **False-positive controls.** A PR with a known wrong finding. Pass means the verifier rejects it
  or leaves it plausible, and no confirmed must-fix appears.

## Planted defects (not built yet)

One merged PR with one defect planted per row: a logic bug (R1), a hard-rule break (R2), a dropped
criterion (R3), a weakened test on a guard (R4), a soft convention slip (R6), a stale doc (R6), a
single-use abstraction (R7) and a cleanup item (R7). Each should land in its row.

## Record for each round

Host and model, Claude CLI version, skill revision and, per case, pass or fail, the verdict, the time
and cost, and every confirmed finding the answer key doesn't explain. Count each of those as a false
positive until a check shows otherwise.

## Local checks across hosts

Run `bash evals/scripts.test.sh` with Bash, git, Python 3 and Node 24. It exercises posting with a
stand-in `gh`. It needs no GitHub credentials. For a prompt check, give a fresh verifier each case
separately without the answer key.

- Refactor a numeric cap of 10 from `Math.min(n, 10)` to `n > 10 ? 10 : n`. Keep passing tests
  for 5 and 12. With mutation disabled, unchanged tests alone should produce no finding.
- With mutation enabled, use the same fixture. Removing the cap survives the test for 5 but
  fails the test for 12. Reject a claim that the suite misses that change. Moving the threshold
  to 11 survives both tests. Confirm that gap if reach and the changed result for 11 are proven.

For E2E checks use a disposable authorized target. Exercise failed deploy, test failure and
interruption. Check that the reviewed revision is running and its smoke test passes after each.

## Before adding automatic approval

pr-panel posts `COMMENT` reviews only. Don't add an `--approve` option until an eval round shows it
catches most of the profile's defects that got past review (3 of 4, say), and every false-positive
control holds. An
approval is posted as the user and reads as their sign-off. If it's added later, approve only when the
verdict is `ship` (no must-fix or should-fix), the run is complete, the PR head is unchanged since the
review, the PR isn't the user's own, and the user passed the option. Never post `REQUEST_CHANGES`.

## Changing this skill

- After any change to `scripts/`, run `bash evals/scripts.test.sh`; it must print `all passed`. Add a
  case for every bug fixed.

- Keep SKILL.md within 1,600 words. Procedures go in `references/`.
- No dependency on other personal skills or agents. A repo's own tools (mutation runners,
  compliance skills, docs) are used only when the repo has them, found by discovery or the profile.
- Keep repository-specific names, PRs, tickets and paths out of everything except
  `profiles/private/`.
- Don't add `--json-schema` or `--bare` to the code-review lane (see its brief).
