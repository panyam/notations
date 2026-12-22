#!/usr/bin/env bash
# All of CI, in one place, so GitHub's runs and local runs run the same commands
# (panyam/ci-actions local-ci). Each job in .github/workflows/ci.yml sets up tools and runs one
# `make ci-<group>`, named after the job. `make ci` runs every group.
#
#   scripts/ci.sh verify     install, audit, build, check:esm, lint, spell, the song library, jest
#   scripts/ci.sh all        every group
#
# Each step prints `ci: <step> start`, then `ci: <step> pass|FAIL, <details>`, with its output in
# $log_dir/<step>.log. A failed step doesn't stop the others; the script exits 1 at the end. The
# run ends with one `local-ci-summary:` line, also written to $GITHUB_STEP_SUMMARY on GitHub.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
# A run from a git hook inherits GIT_DIR, which would point the library's git clone at this repo.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)

groups_all=(verify)
group=${1:-all}
case " all ${groups_all[*]} " in *" $group "*) ;; *) echo "usage: $0 [all|${groups_all[*]// /|}]" >&2; exit 2 ;; esac

log_dir=${LOCAL_CI_ARTIFACTS:-$(mktemp -d)}
mkdir -p "$log_dir"
failed=0 steps=0 failed_steps=()

# step <name> <command...>: runs it with its output in $log_dir/<name>.log, and prints one line.
step() {
  local name=$1 start=$SECONDS
  shift
  steps=$((steps + 1))
  echo "ci: $name start"
  if "$@" >"$log_dir/$name.log" 2>&1; then
    echo "ci: $name pass, $((SECONDS - start))s"
  else
    echo "ci: $name FAIL, $((SECONDS - start))s. Log: $log_dir/$name.log" >&2
    tail -20 "$log_dir/$name.log" | sed 's/^/  /' >&2
    # On GitHub the log folder goes away with the runner, so the whole log goes in the job output.
    [ -z "${GITHUB_ACTIONS:-}" ] || cat "$log_dir/$name.log" >&2
    failed=1
    failed_steps+=("$name")
  fi
}

# Spelling doesn't depend on Node, and cspell 10 needs Node 22.18 or later, so the Node 20 leg of
# the matrix skips it.
spell() {
  if node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a == 22 && b >= 18) ? 0 : 1)'; then
    pnpm run spell
  else
    echo "skipped: cspell 10 needs Node 22.18 or later, and this is Node $(node --version)"
  fi
}

# The ci.yml job runs this once per Node version in its matrix. check:esm is the reason: Node
# classifies lib/esm from its own package.json marker on every version, but only 22.12 and later
# fall back to sniffing module syntax. A local run uses the machine's Node.
group_verify() {
  step check-workflows scripts/local-ci check-workflows
  step check-binaries scripts/local-ci check-binaries
  # --ignore-scripts keeps the root `prepare` script from building during install, so a broken
  # build reports as a failed build step rather than a failed install.
  step install pnpm install --frozen-lockfile --ignore-scripts
  step audit pnpm audit --prod
  step build pnpm run build
  step check-esm pnpm run check:esm
  step lint pnpm run lint
  step spell spell
  # Clones notation_demos into .cache/ at the commit docs/library.json pins, writes
  # docs/content/library/, and fails if any song doesn't parse (#71). links.spec then checks the
  # pages' links.
  step library pnpm run library
  step test pnpm test
}

run_group() {
  case "$1" in
    verify) group_verify ;;
  esac
}

echo "ci: $group (logs in $log_dir)"
if [ "$group" = all ]; then
  for g in "${groups_all[@]}"; do run_group "$g"; done
else
  run_group "$group"
fi

# make ci leaves the tracked files as it found them.
dirty=$(git status --porcelain)
if [ -n "$dirty" ]; then
  echo "ci: the run left the tree dirty:" >&2
  echo "$dirty" | sed 's/^/  /' >&2
  failed=1
  failed_steps+=("clean-tree")
fi

tests=$(grep -hoE '^Tests: .*' "$log_dir/test.log" 2>/dev/null | head -1 | tr -s ' ')
line="local-ci-summary: $group: $steps steps, node $(node --version)${tests:+, jest $tests}"
[ "$failed" = 0 ] || line="$line, FAILED: ${failed_steps[*]}"
echo "$line"
[ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "$line" >>"$GITHUB_STEP_SUMMARY"
exit "$failed"
