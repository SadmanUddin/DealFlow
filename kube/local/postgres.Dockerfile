FROM postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325
# The fixture always starts as UID 70, so its root-only entrypoint helper is unused.
RUN apk upgrade --no-cache && rm /usr/local/bin/gosu
USER 70:70
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD pg_isready -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-postgres}" || exit 1
