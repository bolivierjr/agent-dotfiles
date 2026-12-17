# agent-dotfiles

Personal skills for coding agents (Claude Code and Codex).

| Skill | What it does |
|---|---|
| [<code>pr&#8209;panel</code>](skills/pr-panel/SKILL.md) | Reviews a GitHub PR, branch or commit range with a panel of review lanes and one verifier, and posts to the PR only when asked |

## Install

Link each skill into the folders the agents read:

```bash
ln -s "$PWD/skills/pr-panel" ~/.claude/skills/pr-panel   # Claude Code
ln -s "$PWD/skills/pr-panel" ~/.agents/skills/pr-panel   # Codex
```

## Private files

Each skill keeps repository-specific material (internal PR numbers, tickets, paths) in
`skills/<skill>/profiles/private/`, which git ignores. Back those up separately.
