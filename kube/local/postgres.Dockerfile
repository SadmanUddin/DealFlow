FROM postgres:17-alpine@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67
# The fixture always starts as UID 70, so its root-only entrypoint helper is unused.
RUN rm /usr/local/bin/gosu
USER 70:70
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD pg_isready -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-postgres}" || exit 1
