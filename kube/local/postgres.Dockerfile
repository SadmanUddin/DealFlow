FROM postgres:17-alpine@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67
# The fixture always starts as UID 70, so its root-only entrypoint helper is unused.
RUN rm /usr/local/bin/gosu
USER 70:70
