#!/usr/bin/env bash
set -euo pipefail

base=${1:?Usage: candidate-record.sh ARTIFACT_DIRECTORY ATTEMPT}
attempt=${2:?Missing run attempt}
for image in backend frontend clamav; do
  digest=$(cat "$base/candidate-$image-$attempt/digest.txt")
  [[ $digest =~ ^sha256:[a-f0-9]{64}$ ]] || exit 1
  printf '%s\n' "ghcr.io/sadmanuddin/dealflow-$image@$digest"
done
