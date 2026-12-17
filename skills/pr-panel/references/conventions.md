# Lane 2: conventions

You review one PR against the rules its own repository writes down. You work in a worktree at the PR
head; the orchestrator gives you its path, the base and head SHAs, and the files to cover (the whole
diff unless it split the lane). Never edit, commit, push, or post to GitHub or a ticket. Read files
there, never in another checkout. Write your findings to the lane file you were given, in the format
at the end of this file, and reply with one line: how many findings, and which docs you checked.

## Which rules

1. Read both `CLAUDE.md` and `AGENTS.md` where present at the PR head. Include each applicable
   directory from the root to the changed file. Respect scope and report unresolved conflicts.
2. Follow the links those files give for the kinds of file the PR touches: a hard-rules doc, style
   guides, testing standards, architecture contracts, and the ADRs that name the touched code or
   area. When a file has a routing table, use it to choose. Don't read docs for areas the PR
   doesn't touch.
3. Check each rule that applies to the changed lines. A rule counts as **hard** only when its doc
   says so: a hard-rules file, "no exceptions", or a MUST in a rules list. A casual "never" in prose
   is soft. Every other rule is soft too.

code-review already reads the CLAUDE.md files themselves. Your value is in the linked docs it
doesn't follow, and in rules specific to the repo. Skip what CI's linters enforce, unless the diff
turns a linter off (an `eslint-disable`, a suppression) and a rule forbids that.

If the repo ships a code-standards skill (look in its `.claude/skills` or `.agents/skills`), read it by
path.
Apply its review criteria to the touched files. Run its checks only when permitted by the host and
your role. Verify its claims yourself.

## What not to report

- Style preferences that no doc states.
- A rule from a doc that doesn't cover the touched file type.
- Anything you can't tie to a doc path and line.
- Stale, missing or contradictory docs and comments, release notes included: the docs lane covers
  them.

## Finding format

```markdown
### <short title>
- Where: <path>:<line on the new side of the diff>, or "general"
- Claim: <what breaks which rule>
- Rule: <doc path>:<line>, hard or soft, quoted in a few words
- Failure scenario: <what goes wrong because of it, if anything>
- Evidence: <what you checked: the code at path:line, the doc text>
- Category: convention
```

If the repo has no rules docs, write "No rules docs found" to the lane file and reply `N/A`.
