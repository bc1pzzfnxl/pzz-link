#!/bin/sh
# install-wish-lock-hooks.sh - install the local lock check in this repo.
#
# Installs a commit-msg hook that runs scripts/wish-lock-check.sh --staged on the staged
# changes. It has to be commit-msg (not pre-commit) because only commit-msg can read the
# commit message and honour a human's "wish-lock: approved".
#
#   sh scripts/install-wish-lock-hooks.sh            install (safe to re-run)
#   sh scripts/install-wish-lock-hooks.sh --remove   undo the shared-hooks setup below
#
# Safety rules, so it never breaks your setup:
#  - It never edits, renames or overwrites anyone else's hook file.
#  - Normal repo: it only writes a commit-msg hook that is missing or already ours. If another
#    commit-msg hook exists, it prints the one line to add to it yourself.
#  - core.hooksPath points outside the repo (a shared or global hooks folder): the lock still
#    gets enforced locally. It creates a small folder inside .git/ with one tiny script per git
#    hook name, sets core.hooksPath for THIS clone only to that folder, and records your original
#    folder in `git config wish.chainHooksPath`. Every script runs your original hook, untouched,
#    from its original path (commit-msg runs the lock check first). Nothing is committed.
#    --remove deletes the folder and unsets the two config keys.

set -eu

top=$(git rev-parse --show-toplevel) || { echo "not inside a git repository" >&2; exit 1; }
cd "$top"
[ -f scripts/wish-lock-check.sh ] || { echo "scripts/wish-lock-check.sh not found in $top" >&2; exit 1; }
chmod +x scripts/wish-lock-check.sh 2>/dev/null || true

line='sh "$(git rev-parse --show-toplevel)/scripts/wish-lock-check.sh" --staged --msg-file "$1" || exit 1'
common=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)
mine="$common/wish-hooks"

if [ "${1:-}" = "--remove" ]; then
  if [ "$(git config --local --get core.hooksPath 2>/dev/null || true)" = "$mine" ]; then git config --local --unset core.hooksPath; fi
  git config --local --unset wish.chainHooksPath 2>/dev/null || true
  rm -rf "$mine"
  echo "Removed the wish hooks folder. Your own hooks setup is back as it was."
  exit 0
fi

expand() { case "$1" in "~"|"~/"*) printf '%s\n' "$HOME${1#\~}" ;; *) printf '%s\n' "$1" ;; esac; }

# Where do hooks live for this repo right now?
configured=$(git config --get core.hooksPath 2>/dev/null || true)
recorded=$(git config --local --get wish.chainHooksPath 2>/dev/null || true)
if [ -n "$configured" ] && [ "$(expand "$configured")" = "$mine" ]; then
  # Already pointing at our folder (a re-run): the real hooks folder is the recorded one.
  chain=$recorded
elif [ -n "$configured" ]; then
  chain=$(expand "$configured")
  case "$chain" in /*) ;; *) chain="$top/$chain" ;; esac
else
  chain=""
fi

if [ -n "$chain" ]; then
  phystop=$(pwd -P)
  physchain=$( (cd "$chain" 2>/dev/null && pwd -P) || printf '%s' "$chain")
  case "$physchain" in
    "$phystop"/*) chain="" ;;   # hooks folder is inside this repo (for example .husky): handled as a normal repo below
  esac
fi

if [ -n "$chain" ]; then
  # Shared hooks folder outside this repo: chain to it, never modify it.
  mkdir -p "$mine"
  for name in applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg \
              commit-msg post-commit pre-rebase post-checkout post-merge pre-push pre-auto-gc post-rewrite \
              reference-transaction push-to-checkout; do
    {
      echo '#!/bin/sh'
      echo '# wish-lock-chain: runs the hook from your shared hooks folder, unchanged'
      [ "$name" = commit-msg ] && echo "$line"
      echo 'c=$(git config --get wish.chainHooksPath 2>/dev/null) || exit 0'
      echo "[ -x \"\$c/$name\" ] && exec \"\$c/$name\" \"\$@\""
      echo 'exit 0'
    } > "$mine/$name"
    chmod +x "$mine/$name"
  done
  git config --local wish.chainHooksPath "$chain"
  git config --local core.hooksPath "$mine"
  echo "Lock hook installed for this clone, alongside your shared hooks."
  echo "  shared hooks (untouched, still run): $chain"
  echo "  this clone now uses:                 $mine  (core.hooksPath, local config only)"
  echo "  undo any time: sh scripts/install-wish-lock-hooks.sh --remove"
  exit 0
fi

# Normal repo (or hooks folder inside the repo).
hooks=$(git rev-parse --path-format=absolute --git-path hooks 2>/dev/null || true)
if [ -z "$hooks" ]; then
  hooks=$(git rev-parse --git-path hooks); case "$hooks" in /*) ;; *) hooks="$top/$hooks" ;; esac
fi
mkdir -p "$hooks"
hook="$hooks/commit-msg"
if [ -e "$hook" ] && ! grep -q '# wish-lock-check' "$hook"; then
  echo "A commit-msg hook already exists at $hook, so I did not touch it."
  echo "Add this line to it (after the shebang):"
  echo "  $line"
  exit 0
fi

cat > "$hook" <<HOOK
#!/bin/sh
# wish-lock-check
$line
HOOK
chmod +x "$hook"
echo "Installed $hook."
