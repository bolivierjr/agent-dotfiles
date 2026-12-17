# agent-dotfiles

Personal skills for coding agents (Claude Code and Codex).

| Skill | What it does |
|---|---|
| [<code>pr&#8209;panel</code>](skills/pr-panel/README.md) | Reviews a GitHub PR, branch or commit range with a panel of review lanes and one verifier, and posts to the PR only when asked |

Each skill's README lists what it needs and how to use it.

## Install

Link a skill's folder into the folders the agents read:

```bash
ln -s "$PWD/skills/<skill>" ~/.claude/skills/<skill>   # Claude Code
ln -s "$PWD/skills/<skill>" ~/.agents/skills/<skill>   # Codex
```

## Private files

A skill keeps repository-specific eval cases, which name internal PR numbers, tickets and paths, in
`skills/<skill>/evals/private/`, which git ignores. Back those up separately.
