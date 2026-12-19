#!/usr/bin/env bash
# SessionStart: say when this checkout's main is behind origin/main, so an
# agent does not read or edit stale code (hub-xw3m6). Prints nothing when
# current, on another branch, or offline.
root=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
[[ $(git -C "$root" symbolic-ref --short -q HEAD) == main ]] || exit 0
GIT_TERMINAL_PROMPT=0 git -C "$root" fetch -q origin main 2>/dev/null || exit 0
behind=$(git -C "$root" rev-list --count HEAD..origin/main 2>/dev/null) || exit 0
(( behind > 0 )) || exit 0
echo "This beads-hub checkout is $behind commits behind origin/main. Read and edit main in a worktree: git worktree add <path> origin/main (AGENTS.md)."
