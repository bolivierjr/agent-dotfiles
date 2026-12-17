#!/usr/bin/env bash
# Make or remove a detached review worktree for one pr-panel run.
#
#   worktree.sh add    <repo_root> <worktree_path> <head_sha> [<pr_number> [<remote>]]
#   worktree.sh remove <repo_root> <worktree_path>
#
# Both paths must be absolute, and the worktree must be outside the repository. add: fetches
# pull/<pr>/head from <remote> (default origin) when a PR number is given, creates the worktree at
# <head_sha> with git hooks off (a post-checkout hook can run a full npm install), links the main
# checkout's node_modules (not in an npm-workspaces repo) and the gitignored files a spec-workflow.yaml
# `linked_paths` list names, and prints the worktree path. It replaces a worktree of this repository
# left at the same path, and refuses to touch anything else there.
set -euo pipefail

cmd=${1:-}
repo=${2:-}
wt=${3:-}
[[ -n "$cmd" && -n "$repo" && -n "$wt" ]] || {
  echo "usage: worktree.sh add <repo_root> <worktree_path> <head_sha> [<pr> [<remote>]] | remove <repo_root> <worktree_path>" >&2
  exit 2
}
[[ "$repo" == /* && "$wt" == /* ]] || { echo "repo_root and worktree_path must be absolute paths" >&2; exit 2; }
repo=$(cd "$repo" && pwd -P)
common=$(cd "$repo" && cd "$(git rev-parse --git-common-dir)" && pwd -P)

# Canonical worktree path without creating anything: resolve the nearest existing ancestor, so `..`
# and symlinks can't hide a path inside the repository, and keep the rest as written.
canonical() {
  local head=$1 tail=""
  while [[ ! -d "$head" ]]; do
    tail="/$(basename "$head")$tail"
    head=$(dirname "$head")
  done
  local resolved
  resolved="$(cd "$head" && pwd -P)$tail"
  [[ "$resolved" != *"/../"* && "$resolved" != *"/.." ]] || { echo "worktree_path must not contain .. below an existing directory" >&2; exit 2; }
  echo "$resolved"
}
[[ ! -L "$wt" ]] || { echo "worktree_path must not be a symlink" >&2; exit 2; }
wt=$(canonical "$wt")
case "$wt/" in
  "$repo"/*) echo "worktree_path must be outside the repository" >&2; exit 2 ;;
esac

# True only when $wt is a worktree of this repository: its .git is a file pointing into
# <common git dir>/worktrees/.
ours() {
  [[ -f "$wt/.git" ]] || return 1
  local gitdir
  gitdir=$(sed -n 's/^gitdir: //p' "$wt/.git")
  [[ -n "$gitdir" ]] || return 1
  gitdir=$(cd "$(dirname "$gitdir")" 2>/dev/null && pwd -P)/$(basename "$gitdir")
  [[ "$gitdir" == "$common/worktrees/"* ]]
}

remove() {
  if git -C "$repo" worktree list --porcelain | grep -qxF "worktree $wt"; then
    git -C "$repo" worktree remove --force "$wt"
  elif [[ -e "$wt" ]]; then
    if ours || [[ -d "$wt" && -z "$(ls -A "$wt")" ]]; then
      rm -rf "$wt"
    else
      echo "$wt exists and is not a worktree of $repo; leaving it" >&2
      exit 1
    fi
  fi
  git -C "$repo" worktree prune
}

link_from_repo() {
  local rel=$1 parent="$wt" part
  local -a parts
  [[ -e "$repo/$rel" ]] || return 0
  # Check every component before creating directories under the PR's tree.
  IFS=/ read -r -a parts <<< "$rel"
  for part in "${parts[@]}"; do
    parent="$parent/$part"
    if [[ "$part" == .. || -L "$parent" ]]; then
      echo "unsafe link destination: $parent" >&2
      return 1
    fi
  done
  [[ ! -e "$wt/$rel" ]] || return 0
  mkdir -p "$(dirname "$wt/$rel")"
  ln -s "$repo/$rel" "$wt/$rel"
}

case "$cmd" in
  add)
    head=${4:-}
    pr=${5:-}
    remote=${6:-origin}
    [[ -n "$head" ]] || { echo "add needs <head_sha>" >&2; exit 2; }
    mkdir -p "$(dirname "$wt")"
    if [[ -n "$pr" ]]; then
      git -C "$repo" fetch -q "$remote" "pull/$pr/head"
    fi
    git -C "$repo" cat-file -e "$head^{commit}" 2>/dev/null || {
      echo "commit $head is not in $repo; fetch it first" >&2
      exit 1
    }
    remove
    git -C "$repo" -c core.hooksPath=/dev/null worktree add --detach -q "$wt" "$head"
    if [[ -f "$wt/package.json" ]]; then
      if grep -q '"workspaces"' "$wt/package.json"; then
        echo "npm workspaces: node_modules not linked; tests needing it can't run in this worktree" >&2
      else
        link_from_repo node_modules
      fi
    fi
    # spec-workflow.yaml can list gitignored files a checkout needs, such as a seed database.
    if [[ -f "$repo/spec-workflow.yaml" ]]; then
      list=$(sed -n 's/^linked_paths:[[:space:]]*\[\(.*\)\].*/\1/p' "$repo/spec-workflow.yaml")
      IFS=',' read -r -a paths <<< "$list"
      for p in "${paths[@]}"; do
        p=$(echo "$p" | tr -d "[:space:]\"'")
        [[ -n "$p" && "$p" != node_modules && "$p" != /* && "$p" != *..* ]] && link_from_repo "$p"
      done
    fi
    echo "$wt"
    ;;
  remove)
    remove
    ;;
  *)
    echo "unknown command: $cmd" >&2
    exit 2
    ;;
esac
