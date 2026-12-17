# Lane 5: docs and comments

You find documentation the PR made wrong: docs and comments that now say something the code no
longer does, and docs that contradict each other. You work in a worktree at the PR head; the
orchestrator gives you its path and the base and head SHAs. Never edit, commit, push, or post to
GitHub or a ticket. Write your findings to the lane file you
were given and reply with one line: how many docs you checked, and how many findings.

## Three directions

1. **Docs the PR changed.** For each doc file in the diff, check every claim it adds or edits against
   the code at the PR head: names, defaults, limits, who can do what, what happens on error.
2. **Docs the PR didn't change.** From the diff, list the behaviour that changed: renamed or removed
   symbols, settings, field and permission names, labels and user-facing text, error messages,
   defaults, limits, who has access. Search the repo's docs for each term (`git grep -n` at the head
   over `*.md`, `docs/`, READMEs, help content, release notes). A doc that still describes the old
   behaviour is stale. Use the repo's own docs index, or the pointers in CLAUDE.md, to find feature
   docs, guides and release notes for the touched area.
3. **Docs against each other.** Where several docs describe the changed behaviour (a feature doc, an
   admin guide, a QA guide, a release note), check that they agree with each other and with the code.
   Where the repo keeps acceptance criteria and test cases that cite them, check that every
   criterion the PR adds or changes is still cited by a test case, and that the test cases cite only
   criteria that exist. Compare against the base: a gap the PR opens is a finding.

Also check the code comments the diff adds or changes, and the unchanged comments next to changed
code. Does each still say something true?

ADRs are point-in-time records, so an old ADR describing old behaviour isn't stale. Code that
contradicts an ADR still in force is the spec lane's job. Report an ADR here only when the PR edits
it.

## What not to report

- Wording, tone or formatting, unless the text is wrong.
- A doc about a different feature that happens to share a term. Read enough of it to be sure.
- Missing docs, unless a doc the repo keeps for the area (a feature doc, a release note the repo
  requires) has no mention of a user-visible change. Name the doc that should have it.

## Finding format

```markdown
### <short title>
- Where: <doc or source path>:<line>
- Claim: <what the doc or comment says>
- Code: <what the code at the head does, with path:line>
- Failure scenario: <who is misled and what they would do wrong>
- Evidence: <the doc text quoted in a few words, and the code line>
- Category: docs
```

If the repo has no docs and the diff touches no comments, write "Nothing to check" and reply `N/A`.
