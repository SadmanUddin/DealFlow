#!/usr/bin/env bash
set -euo pipefail

environment=${1:?Usage: check-environment.sh ENVIRONMENT}
case "$environment" in
  release-signing|production) ;;
  *) exit 2 ;;
esac

mode=${ENVIRONMENT_APPROVAL_MODE:-independent}
owner=${GITHUB_REPOSITORY_OWNER:?}
endpoint="repos/${GITHUB_REPOSITORY:?}/environments/$environment"
if ! gh api "$endpoint" |
    jq -e --arg mode "$mode" --arg owner "$owner" '
      .can_admins_bypass == false and
      .deployment_branch_policy == {protected_branches:false, custom_branch_policies:true} and
      any(.protection_rules[]?; .type == "required_reviewers" and
        (($mode == "independent" and .prevent_self_review == true and (.reviewers | length > 0)) or
         ($mode == "owner" and .prevent_self_review == false and
          [.reviewers[]? | {type, login: .reviewer.login}] == [{type:"User", login:$owner}])))
    ' >/dev/null; then
  echo "Environment $environment is missing the configured reviewer rule, main-only policy, or administrator bypass restriction" >&2
  exit 1
fi

if ! gh api "$endpoint/deployment-branch-policies" |
    jq -e '.total_count == 1 and [.branch_policies[]? | {name, type}] == [{name:"main", type:"branch"}]' >/dev/null; then
  echo "Environment $environment must allow only the main branch" >&2
  exit 1
fi
