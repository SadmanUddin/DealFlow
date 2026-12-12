#!/usr/bin/env bash
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
record=${1:-$release_record}
umask 077
snapshot=$(mktemp)
trap 'rm -f -- "$snapshot"' EXIT
[[ -f $record ]] || fail "Approved release record unavailable"
cp "$record" "$snapshot"
check_release_approval "$snapshot"
"$root/scripts/verify-images.sh" "$snapshot" >&2
# The hash is checked against the exact captured record. Only verified JSON goes to stdout.
cat "$snapshot"
