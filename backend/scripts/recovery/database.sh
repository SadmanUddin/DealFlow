#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() { printf '%s\n' "$1" >&2; exit 1; }
mode=${1:-}
archive=${2:-}
[[ -n "$archive" && "${RECOVERY_ENVIRONMENT:-}" =~ ^[a-z][a-z0-9-]+$ ]] ||
  fail 'Usage: database.sh {backup|verify|restore} ARCHIVE with an explicit RECOVERY_ENVIRONMENT.'

check_archive() {
  [[ -f "$archive" && -f "$archive.sha256" && -r "${AGE_IDENTITY_FILE:-}" ]] ||
    fail 'Encrypted archive, checksum, and AGE_IDENTITY_FILE are required.'
  expected=$(cat "$archive.sha256")
  actual=$(openssl dgst -sha256 -r "$archive" | cut -d ' ' -f1)
  [[ "$actual" == "$expected" ]] || fail 'Encrypted archive checksum mismatch.'
  age --decrypt -i "$AGE_IDENTITY_FILE" "$archive" | { pg_restore --list && cat; } >/dev/null ||
    fail 'Archive authentication or PostgreSQL archive validation failed.'
}

case "$mode" in
  backup)
    [[ -n "${PGHOST:-}" && -n "${PGDATABASE:-}" && -n "${PGUSER:-}" &&
       -n "${AGE_RECIPIENT:-}" && ! -e "$archive" && ! -e "$archive.sha256" ]] ||
      fail 'Set explicit PostgreSQL source and AGE_RECIPIENT. Archive destination must be new.'
    tmp=$(mktemp "${archive}.partial.XXXXXX")
    trap 'rm -f -- "$tmp"' EXIT
    pg_dump --format=custom --no-owner --no-acl --lock-wait-timeout=10000 2>/dev/null |
      age --encrypt -r "$AGE_RECIPIENT" > "$tmp" ||
      fail 'Database dump or encryption failed.'
    ln "$tmp" "$archive"
    openssl dgst -sha256 -r "$archive" | cut -d ' ' -f1 > "$archive.sha256"
    printf '%s\n' 'Encrypted database backup created.'
    ;;
  verify)
    check_archive
    printf '%s\n' 'Encrypted database archive passed integrity checks.'
    ;;
  restore)
    [[ "$RECOVERY_ENVIRONMENT" == isolated-recovery &&
       "${PGHOST:-}" =~ ^(127\.0\.0\.1|::1)$ &&
       "${PGPORT:-}" =~ ^[0-9]+$ &&
       "${PGDATABASE:-}" =~ ^[a-z][a-z0-9_]*_recovery$ &&
       "${RECOVERY_CONFIRM_DATABASE:-}" == "$PGDATABASE" &&
       -z "${PGSERVICE:-}${PGHOSTADDR:-}${PGOPTIONS:-}" ]] ||
      fail 'Restore requires an explicit loopback PostgreSQL recovery database and matching confirmation.'
    check_archive
    empty=$(psql -X -At -v ON_ERROR_STOP=1 -c "
      SELECT COUNT(*) FROM pg_catalog.pg_namespace n
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'public')
        AND n.nspname NOT LIKE 'pg_%'
      UNION ALL SELECT COUNT(*) FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
      UNION ALL SELECT COUNT(*) FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public';" 2>/dev/null) || fail 'Could not validate the recovery database.'
    [[ "$empty" == $'0\n0\n0' ]] || fail 'The recovery database must be empty.'
    age --decrypt -i "$AGE_IDENTITY_FILE" "$archive" |
      pg_restore --dbname="$PGDATABASE" --single-transaction --exit-on-error --no-owner --no-acl 2>/dev/null ||
      fail 'Restore failed. PostgreSQL rolled back the restore transaction.'
    printf '%s\n' 'Database archive restored to the isolated target.'
    ;;
  *) fail 'Expected backup, verify, or restore.' ;;
esac
