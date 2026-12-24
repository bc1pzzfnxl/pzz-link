#!/bin/sh
# wish-lock-check.sh - fail if locked wish proof files changed, unless a human approved it.
#
# Locked paths: bench/ and tests/locked/ (override with WISH_LOCKED_PATHS, space-separated).
# Approval: the commit message, or the PR title/body, contains the token
#   wish-lock: approved        (override the token with WISH_LOCK_TOKEN)
# Only a human adds the token.
#
# New lock files are allowed: adding a file under a locked path that did not exist
# in the base is how a wish writes its proof. Modifying, deleting, renaming or
# changing the mode or type of a locked file that already existed is blocked.
# Every commit in the range is checked against its parent, so adding a lock file
# and editing it later in the same branch is still caught.
#
# Usage:
#   wish-lock-check.sh [--base REF] [--head REF] [--pr-text-file FILE]
#       Range check for CI. Default head: HEAD. Default base: merge-base of HEAD
#       with origin/main, origin/master or the upstream branch.
#   wish-lock-check.sh --staged [--msg-file FILE]
#       Local hook: checks the staged changes against HEAD. FILE is the commit
#       message (the commit-msg hook passes its argument).
#
# Exit: 0 = ok, 1 = locked files changed without approval, 2 = usage or git error.

set -u

LOCKED=${WISH_LOCKED_PATHS:-"bench tests/locked"}
TOKEN=${WISH_LOCK_TOKEN:-"wish-lock: approved"}

usage() { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
die() { echo "wish-lock-check: $*" >&2; exit 2; }

is_locked() {
  for p in $LOCKED; do
    p=${p%/}
    case "$1" in "$p"|"$p"/*) return 0 ;; esac
  done
  return 1
}

has_token() { printf '%s' "$1" | grep -qF -- "$TOKEN"; }

# changed_locked OLD NEW
# Prints "STATUS<TAB>PATH" for locked files that existed in OLD and changed.
# Prints "__ERROR__" if git fails.
changed_locked() {
  old=$1; new=$2
  tmp=$(mktemp) || { echo __ERROR__; return; }
  if [ "$new" = ":index" ]; then
    if git rev-parse -q --verify HEAD >/dev/null 2>&1; then
      git diff --cached --name-status --no-renames -z > "$tmp" 2>/dev/null || { rm -f "$tmp"; echo __ERROR__; return; }
    else
      git diff --cached --name-status --no-renames -z "$(git hash-object -t tree /dev/null)" > "$tmp" 2>/dev/null || { rm -f "$tmp"; echo __ERROR__; return; }
    fi
  elif [ -z "$old" ]; then
    git diff-tree --root --no-commit-id -r --name-status --no-renames -z "$new" > "$tmp" 2>/dev/null || { rm -f "$tmp"; echo __ERROR__; return; }
  else
    git diff --name-status --no-renames -z "$old" "$new" > "$tmp" 2>/dev/null || { rm -f "$tmp"; echo __ERROR__; return; }
  fi
  # -z output is STATUS NUL PATH NUL; turn NULs into newlines (paths with newlines are not supported).
  tr '\0' '\n' < "$tmp" | {

    while IFS= read -r status && IFS= read -r path; do
      is_locked "$path" || continue
      case "$status" in A*) continue ;; esac   # new lock file: allowed
      printf '%s\t%s\n' "$status" "$path"
    done
  }
  rm -f "$tmp"
}

report() { # $1 label, $2 offenders
  echo "wish-lock-check: $1 changes locked wish proof files without '$TOKEN':" >&2
  printf '%s\n' "$2" | sed 's/^/  /' >&2
  echo "These files are the wish's locked proof. If you (a human) mean to change them," >&2
  echo "add '$TOKEN' to the commit message or the PR title/body." >&2
}

mode=range
base=""; head_ref="HEAD"; prfile=""; msgfile=""; have_msg=0
while [ $# -gt 0 ]; do
  case "$1" in
    --base) [ $# -ge 2 ] || usage; base=$2; shift 2 ;;
    --head) [ $# -ge 2 ] || usage; head_ref=$2; shift 2 ;;
    --pr-text-file) [ $# -ge 2 ] || usage; prfile=$2; shift 2 ;;
    --staged) mode=staged; shift ;;
    --msg-file) [ $# -ge 2 ] || usage; msgfile=$2; have_msg=1; shift 2 ;;
    -h|--help) usage ;;
    *) echo "wish-lock-check: unknown argument: $1" >&2; usage ;;
  esac
done

git rev-parse --git-dir >/dev/null 2>&1 || die "not inside a git repository"

if [ "$mode" = staged ]; then
  msg=""
  if [ "$have_msg" = 1 ] && [ -f "$msgfile" ]; then msg=$(cat "$msgfile"); fi
  bad=$(changed_locked HEAD :index)
  case "$bad" in *__ERROR__*) die "git diff failed" ;; esac
  [ -n "$bad" ] || exit 0
  has_token "$msg" && exit 0
  report "this commit" "$bad"; exit 1
fi

# Range mode
git rev-parse -q --verify "$head_ref^{commit}" >/dev/null || die "head '$head_ref' is not a commit"

# A base that is not in this checkout (after a force-push the old tip is gone) is not an error:
# fall back to checking every commit reachable from head, which is stricter, never looser.
if [ -n "$base" ] && [ "$base" != 0000000000000000000000000000000000000000 ] && ! git rev-parse -q --verify "$base^{commit}" >/dev/null 2>&1; then
  echo "wish-lock-check: base '$base' is not in this checkout (force-push?); checking the full history instead." >&2
  base="__none__"
fi

case "$base" in
  __none__) base="" ;;
  ""|0000000000000000000000000000000000000000)
    base=""
    for ref in @{upstream} origin/HEAD origin/main origin/master main master; do
      if git rev-parse -q --verify "$ref^{commit}" >/dev/null 2>&1; then
        mb=$(git merge-base "$ref" "$head_ref" 2>/dev/null) || mb=""
        # A base equal to head means the branch is already merged; skip it.
        if [ -n "$mb" ] && [ "$mb" != "$(git rev-parse "$head_ref")" ]; then base=$mb; break; fi
        # mb == head: the ref is this branch itself, so it tells us nothing. Leave base empty.
      fi
    done
    ;;
  *)
    git rev-parse -q --verify "$base^{commit}" >/dev/null || die "base '$base' is not a commit"
    ;;
esac

prtext=""
[ -n "$prfile" ] && [ -f "$prfile" ] && prtext=$(cat "$prfile")
pr_ok=0
has_token "$prtext" && pr_ok=1

fail=0
if [ -n "$base" ]; then
  commits=$(git rev-list --reverse "$base..$head_ref") || die "git rev-list failed"
else
  commits=$(git rev-list --reverse "$head_ref") || die "git rev-list failed"
fi

for sha in $commits; do
  parent=$(git rev-parse -q --verify "$sha^1" 2>/dev/null) || parent=""
  bad=$(changed_locked "$parent" "$sha")
  case "$bad" in *__ERROR__*) die "git diff failed for $sha" ;; esac
  [ -n "$bad" ] || continue
  [ "$pr_ok" = 1 ] && continue
  has_token "$(git log -1 --format=%B "$sha")" && continue
  report "commit $(git rev-parse --short "$sha")" "$bad"
  fail=1
done
exit $fail
