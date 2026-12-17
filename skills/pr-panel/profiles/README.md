# Repo profiles

A profile gives pr-panel what it can't discover on its own in one repository: a mutation runner,
files to link into the worktrees, a code-standards skill to apply, and that repository's eval set.
The skill works without one; a profile only makes the lanes more precise.

Profiles live in `profiles/private/<owner>-<repo>.md`, which git ignores, because they usually name
internal PRs, tickets and paths. The orchestrator reads the profile for the target repository at
setup, if one exists, and passes each section to the lane it names.

## Format

```markdown
# Repo profile: <owner>/<repo>

## Setup
Files to link into the worktrees, and anything setup must know.

## Conventions lane
Code-standards skills or rule docs to apply.

## Spec lane
Where specs, decision logs or tickets live, if not the defaults.

## Mutation lane
Runners per language: the command, how to filter one test, how to recover, what it can't judge.
Checks the repo's build already runs, so the lane doesn't repeat them.

## Eval set
Cases with answer keys that don't come from a model's judgment: defects that got past review (with
the introducing PR and location), mutation fixtures, and false-positive controls.
```

Leave out any section that has nothing to add.
