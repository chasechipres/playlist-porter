#!/usr/bin/env bash
# Claude Code PreToolUse hook: blocks `gh pr create` until README.md has been
# changed on this branch (compared with origin/main), so every PR keeps the
# README in step with the code. Needs only bash and git.

input=$(cat)
case "$input" in
  *"gh pr create"*) ;;
  *) exit 0 ;;
esac

cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
project=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0

# Only guard PRs for this repo. Skip when --repo/-R names another repo...
case "$input" in
  *"--repo "*|*" -R "*)
    case "$input" in
      *"/playlist-porter"*) ;;
      *) exit 0 ;;
    esac ;;
esac
# ...or when the session is working inside a different git repo.
cwd=$(printf '%s' "$input" | grep -o '"cwd" *: *"[^"]*"' | sed 's/^"cwd" *: *"//; s/"$//; s/\\\\/\//g')
if [ -n "$cwd" ]; then
  here=$(cd "$cwd" 2>/dev/null && git rev-parse --show-toplevel 2>/dev/null)
  [ -n "$here" ] && [ "$here" != "$project" ] && exit 0
fi

git fetch -q origin main 2>/dev/null
base=$(git merge-base HEAD origin/main 2>/dev/null) || exit 0  # can't tell; don't block

if git diff --quiet "$base" HEAD -- README.md; then
  echo "Blocked: README.md is unchanged on this branch. Update README.md for this change and commit it before opening the PR. If the README truly needs nothing, say so to the user and ask them to open the PR themselves." >&2
  exit 2
fi
exit 0
