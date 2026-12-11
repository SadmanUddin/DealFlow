FROM clamav/clamav:1.5@sha256:cc5dfc094ba3afcec914ce00a860e9263d24ac6625131fc69c943cdd2bae5f56
RUN apk upgrade --no-cache \
    && sed -i '/^LogFile /d; /^LocalSocket /d' /etc/clamav/clamd.conf \
    && printf '%s\n' 'LocalSocket /tmp/clamd.sock' 'LocalSocketMode 660' \
        'AlertExceedsMax yes' 'AlertEncrypted yes' 'StreamMaxLength 11M' >> /etc/clamav/clamd.conf \
    && sed -i '/^UpdateLogFile /d' /etc/clamav/freshclam.conf
USER 100:101
ENTRYPOINT ["/sbin/tini", "-g", "--", "/bin/sh", "/init-unprivileged"]
