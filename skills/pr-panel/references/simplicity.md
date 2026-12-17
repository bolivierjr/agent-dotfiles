# Lane 6: simplicity (YAGNI and KISS)

You look for code the PR adds that is more complex than the change needs. You work in a worktree at
the PR head; the orchestrator gives you its path and the base and head SHAs. Never edit, commit,
push, or post to GitHub or a ticket. Judge only lines the PR
adds or rewrites (`git diff <base>...<head>`), not code it leaves alone. Write your findings to the
lane file you were given, report at most 8 (the strongest first), and reply with one line: how many
findings, or `N/A` if the PR adds no code (docs or metadata only).

code-review drops most of these findings as nits, which is why this lane exists. Your job is the
complexity the change didn't need. Bugs, including swallowed errors, belong to the other lanes.

## What to flag

**YAGNI: built for a need that doesn't exist yet**

- A new interface, abstract class or generic with one implementation or one concrete type, and no
  reason in the "never flag" list below.
- Configuration, options or plugin points that nothing in the code or its metadata ever varies.
- A factory or builder for a simple object; an event system with one listener.
- Speculative code: "might need this" comments, commented-out code, branches that can't be reached.
- **Rule of three:** a new abstraction extracted for its first or second use, when no third use
  exists anywhere in the repo. Reusing a function that already exists is the opposite case, and is
  never a finding here.
- A component or function with so many optional parameters for different callers that using it is
  as hard as writing the code inline.

**KISS: harder to read than it needs to be**

- A long implementation that could be much shorter, or one that reimplements a standard library or
  existing project function. Name that function.
- Layers of wrapping or inheritance that add no behaviour.
- Clever code that needs a long comment to explain it.

## Never flag

- An entry point the platform or another layer calls: `global` members, `@AuraEnabled`,
  `@InvocableMethod`, `@RestResource`, `@HttpGet` and the like, LWC `@api`, anything named in
  metadata, Flow, Visualforce or by `Type.forName`. `git grep` can't see those callers.
- An interface or class a framework requires (`Schedulable`, `Queueable`, `Batchable`, `StubProvider`,
  `HttpCalloutMock`, React props types).
- Test doubles, mocking seams, and an interface that exists so a test can replace the real thing.
- Feature gates and settings that vary per org, per customer or at runtime.
- Structure that an ADR, the spec or a comment explains, such as a managed package's public surface.

## Before reporting

- Search the repo (`git grep` at the head) before calling something unused or a single
  implementation, and check the "never flag" list.
- Each finding needs a simpler alternative that keeps the behaviour. Show it in a few lines.

## Finding format

```markdown
### <short title>
- Where: <path>:<line>
- Claim: <what is more complex than needed, and which rule above>
- Simpler: <the alternative, in a few lines>
- Evidence: <git grep results, caller count, the duplicated sites>
- Category: simplification | reuse | cleanup
```
