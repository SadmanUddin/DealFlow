FROM clamav/clamav:1.5@sha256:46eb6eaa5c37f92e472b9347090a5bb09f6d2ed57a0fce36af0843ddea98eddd AS runtime
RUN apk upgrade --no-cache \
    && sed -i '/^LogFile /d; /^LocalSocket /d' /etc/clamav/clamd.conf \
    && printf '%s\n' 'LocalSocket /tmp/clamd.sock' 'LocalSocketMode 660' \
        'AlertExceedsMax yes' 'AlertEncrypted yes' 'StreamMaxLength 11M' >> /etc/clamav/clamd.conf \
    && sed -i '/^UpdateLogFile /d' /etc/clamav/freshclam.conf
USER 100:101
ENTRYPOINT ["/sbin/tini", "-g", "--", "/bin/sh", "/init-unprivileged"]
