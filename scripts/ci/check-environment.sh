#!/usr/bin/env bash
set -euo pipefail

environment=${1:?Usage: check-environment.sh ENVIRONMENT}
case "$environment" in
  release-signing|production) ;;
  *) exit 2 ;;
esac
if ! gh api "repos/${GITHUB_REPOSITORY:?}/environments/$environment" |
    jq -e 'any(.protection_rules[]?;
      .type == "required_reviewers" and .prevent_self_review == true and (.reviewers | length > 0))' >/dev/null; then
  echo "Environment $environment requires independent reviewers and prevention of self-review" >&2
  exit 1
fi
