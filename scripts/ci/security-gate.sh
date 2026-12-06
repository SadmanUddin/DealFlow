#!/usr/bin/env bash
set -euo pipefail

for report in "${@:?Usage: security-gate.sh REPORT...}"; do
  findings=$(jq -ce '
    def blocked: .Severity == "HIGH" or .Severity == "CRITICAL";
    if .SchemaVersion != 2 or (.ArtifactName | type) != "string"
    then error("Invalid Trivy report") else
      [ .Results[]? as $result |
        ($result.Vulnerabilities[]? | select(blocked) |
          {target: $result.Target, id: .VulnerabilityID, package: .PkgName, installed: .InstalledVersion, fix: .FixedVersion, severity: .Severity}),
        ($result.Misconfigurations[]? | select(.Status == "FAIL" and blocked) |
          {target: $result.Target, id: .ID, severity: .Severity}),
        ($result.Secrets[]? | {target: $result.Target, id: .RuleID, line: .StartLine})
      ]
    end' "$report")
  if [[ $findings != '[]' ]]; then
    printf 'Security policy failed for %s\n%s\n' "$report" "$findings" >&2
    exit 1
  fi
done
