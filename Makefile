# CI runs these, on GitHub (one group per job in .github/workflows/ci.yml) and locally
# (panyam/ci-actions local-ci). scripts/ci.sh holds the commands.
CI_GROUPS := verify

.PHONY: ci $(addprefix ci-,$(CI_GROUPS)) hooks prepush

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
