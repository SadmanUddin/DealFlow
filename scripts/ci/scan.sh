#!/usr/bin/env bash
set -euo pipefail

report=${1:?Usage: scan.sh REPORT TRIVY_COMMAND [OPTIONS] TARGET}
shift
mkdir -p "$(dirname "$report")"
# Prevent secret values and matching source excerpts from reaching artifacts.
trivy "$@" --format json --exit-code 0 --skip-version-check \
  --config "" --ignorefile /dev/null --secret-config "" |
  jq '
    (.Results[]?.Secrets[]?) |= del(.Match, .Code) |
    del(.Metadata.ImageConfig.config, .Metadata.ImageConfig.history,
        .Results[]?.Misconfigurations[]?.CauseMetadata.Code)
  ' > "$report"
