#!/usr/bin/env bash
set -euo pipefail

report=${1:?Usage: source-scan.sh ABSOLUTE_REPORT_PATH}
snapshot=$(mktemp -d)
trap 'rm -rf "$snapshot"' EXIT
git ls-files -z | tar --no-recursion --null -T - -cf - | tar -xf - -C "$snapshot"
(
  cd "$snapshot"
  scripts/ci/scan.sh "$report" fs --scanners vuln,secret,misconfig --include-dev-deps \
    --file-patterns 'dockerfile:(^|/)dockerfile$' .
)
trivy convert --format sarif --output "${report%.json}.sarif" "$report"
