# agent-dotfiles

Personal skills for coding agents (Claude Code and Codex).

| Skill | What it does |
|---|---|
| [<code>pr&#8209;panel</code>](skills/pr-panel/SKILL.md) | Reviews a GitHub PR, branch or commit range with a panel of review lanes and one verifier, and posts to the PR only when asked |

## Requirements

pr-panel needs these on `PATH`:

| Tool | Used for | Tested with |
|---|---|---|
| git | the review worktrees | 2.56 |
| [GitHub CLI](https://cli.github.com/) (`gh`), signed in with `gh auth login` | finding the PR, posting and editing reviews | 2.107 |
| Node.js 20.11 or newer | the skill's scripts | 24 |
| [Claude Code](https://code.claude.com/) CLI (`claude`) | the built-in code-review lane, including when the panel runs from Codex | 2.1.350 |
| Bash | the worktree script | 3.2 (macOS) |

Python 3 is needed only to run the skill's tests (`bash skills/pr-panel/evals/scripts.test.sh`). The
panel also uses a repository's own mutation runners and ticket tools (a Linear MCP, say) when they
exist, and works without them.

## Install

Link each skill into the folders the agents read:

```bash
ln -s "$PWD/skills/pr-panel" ~/.claude/skills/pr-panel   # Claude Code
ln -s "$PWD/skills/pr-panel" ~/.agents/skills/pr-panel   # Codex
```

## Private files

Each skill keeps repository-specific material (internal PR numbers, tickets, paths) in
`skills/<skill>/profiles/private/`, which git ignores. Back those up separately.
