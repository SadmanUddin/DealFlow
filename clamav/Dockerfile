FROM clamav/clamav:1.4@sha256:55e069d518bf0306ed598f1b8a3c686ec48dfa58361af2515ecc95df1ae0e9a8 AS runtime
RUN apk upgrade --no-cache \
    && sed -i '/^LogFile /d; /^LocalSocket /d' /etc/clamav/clamd.conf \
    && printf '%s\n' 'LocalSocket /tmp/clamd.sock' 'LocalSocketMode 660' \
        'AlertExceedsMax yes' 'AlertEncrypted yes' 'StreamMaxLength 11M' >> /etc/clamav/clamd.conf \
    && sed -i '/^UpdateLogFile /d' /etc/clamav/freshclam.conf
USER 100:101
ENTRYPOINT ["/sbin/tini", "-g", "--", "/bin/sh", "/init-unprivileged"]
