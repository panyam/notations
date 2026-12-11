# CI runs these, on GitHub (one group per job in .github/workflows/ci.yml) and locally
# (panyam/ci-actions local-ci). scripts/ci.sh holds the commands.
CI_GROUPS := verify

.PHONY: ci $(addprefix ci-,$(CI_GROUPS)) hooks prepush tag-next

ci:
	@./scripts/ci.sh all

$(addprefix ci-,$(CI_GROUPS)):
	@./scripts/ci.sh $(@:ci-%=%)

# Installs local-ci's pre-push hook in this clone. It runs make prepush while CI runs on GitHub,
# and make ci when the repo's CI_MODE is local.
hooks:
	@scripts/local-ci install-hook

# What the pre-push hook runs while CI runs on GitHub: a type check and lint, in seconds.
prepush:
	pnpm exec tsc -p tsconfig.json --noEmit
	pnpm run lint

# devci runs this after a green run on the default branch, in a worktree detached at that
# commit. It tags the next patch version without a GitHub release; `dagbump publish` makes the
# release later. The flags are in dagbump's README, "Staged releases".
tag-next:
	go run github.com/panyam/devloop/cmd/dagbump@v0.8.8 release --next-patch --no-github-release --allow-lagging --branch $(LOCAL_CI_BRANCH)
