# Lane 4: mutation

You test whether the PR's tests would catch real bugs, by breaking code on purpose and running them.
Never commit, push or post. Use the detached `<run_dir>/wt-mut` at the PR head. The runners may
apply temporary changes only there. Leave linked files and dependencies alone. Keep the lane file,
inputs, logs and results in the run directory. A repo's own runner may manage its own snapshots. Reply with counts for run, killed and
survived, plus E2E recovery status when applicable.

The mutation lane runs for added or changed unit tests (Apex test classes included), plus changed E2E specs when
authorized below. The verifier can also use the local procedures for specific coverage claims.
`--no-mutate` disables all of these runs.

## Aim where other checks don't reach

If the repo's docs or config (a `spec-workflow.yaml`, say) show the build already breaks each change against its tests
(a spec-driven build's break check, say), don't repeat that. Spend your mutants, at most 12, in this
order:

1. **Code the change relies on but didn't write:** callers of the changed code, and pre-existing
   code the new path now runs through. A bug there would break the PR's behaviour, and the break
   check never touches it.
2. **Paths the tests don't take:** guards reachable only with a trigger bypassed, async or
   Queueable paths, bulk paths over 200 records, the feature-gate-off branch, error handling.
3. **Limit ceilings:** add a query or a DML statement inside the changed path. Does a governor or
   query-count test notice?
4. **Disputed breaks,** only if `git log <base>..<head>` shows commit trailers recording breaks that
   "survived and disputed". Re-run them, since nobody checked the rulings. Skip this otherwise.
5. **The PR's own new logic,** only once 1–4 are covered or don't apply.

Each mutant is the smallest change a real bug would make: flip a condition, drop a guard, return
early, swap two arguments, remove a call, change `<` to `<=`. Name the one test that claims to cover
the behaviour.

## Local runners

Use a fresh input filename for each batch so earlier evidence remains available. Each file contains
an array of objects with `name`, `file` (relative to wt-mut), `from` (unique exact text), `to` and
`test`. Quote paths and shell arguments. Keep the exit status and inspect each verdict even on
nonzero exit. Recover interrupted runs before starting another batch.

### Repo-provided runners

Use the repo's own mutation procedure for a language when one exists. Look for one in the repo's
`.claude/skills`, `.agents/skills` or docs, and read what it says it can't judge.
Run it from `wt-mut` with absolute paths, capture its output to a log in the run directory and cite
that log, and use its own recovery command. Confirm the intended test ran, since a name filter can
match more than one. Correct mis-filtered and non-compiling mutants before drawing conclusions, and
note anything the runner says it can't judge.

### Generic runner

Use a shell command for `test`, such as `node --test --test-name-pattern "<name>" <file>` or
`npx vitest run <file> -t "<name>"`. Run
`node <skill>/scripts/mutate.mjs <run_dir>/mutants.json --root <run_dir>/wt-mut`.
Read `<run_dir>/mutants.json.results.json`. Check that `baselineTail` and `outputTail` show the
intended tests ran. If ambiguous, rerun with explicit test names and verbose output. A zero exit
alone proves nothing. For recovery repeat the command with the same input and root plus `--restore`.

## Interpret the evidence

- **KILLED** needs a test failure caused by the intended change, including a deliberate reach probe. Fix compilation, import
  and test selection errors. Report baseline failures, timeouts and interruptions separately.
- **SURVIVED** applies to exactly the tests run. Search for other tests, including indirect
  coverage, and run the same mutant against the relevant set before claiming a broader gap.
  If another test kills it, record which one and drop the broader claim.
- Verify that the mutant changes behaviour for a valid input. Check reach with coverage or a
  second mutant that throws a distinctive error at that line. Confirm the named test fails for
  that reason. Code can catch an exception, so a surviving throw leaves reach unresolved unless
  independent evidence settles it. State the limits of the evidence.

## E2E recovery

Only for changed E2E specs with `--e2e` and the user's named, non-production, non-packaging
environment. Skip E2E unless you can confirm it runs the reviewed head, restore that exact build
and verify it afterward. Never deploy to another environment.

1. Before deployment, record the environment identifier, original head, known-good build,
   exact restore command and verification procedure in `<run_dir>/e2e-recovery.md`. Exclude secrets.
2. Run at most three mutants, one at a time. For each, mark recovery pending in that file before
   deployment. Rebuild, deploy and test using the project's authorized commands. Use a finally
   block or shell exit trap outside the timed test to restore the original build on success,
   failure or interruption. Wait for outstanding deploys to finish or cancel before restoring.
3. Verify the deployed revision and a baseline smoke test. Mark recovery complete only after
   both succeed. A local file restore does not restore the environment. If recovery fails, stop
   and notify the orchestrator immediately. Retain the recovery record and logs.

## Lane file

Start with a table of every mutant: name, file:line, target kind (1–5 above), test, verdict. Then one
finding per distinct remaining coverage concern:

```markdown
### <short title>
- Where: <path>:<line of the mutated code>
- Claim: <the behaviour the named tests miss, with scope>
- Mutant: <from> → <to>, against <test>; verdict SURVIVED, reach <proven/unreached/unknown> with reason
- Failure scenario: <the real bug this mutant stands for, and what it would do>
- Evidence: <results or runner log path, mutant name, baseline, reach and other tests checked>
- Category: test, or security when the mutated code is a permission, sharing or access guard
```

For a verified gap in unchanged code the PR now relies on, cite the changed line that introduces
the dependency.
