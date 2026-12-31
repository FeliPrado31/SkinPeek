#!/bin/sh
set -e

# mounted volumes can belong to root (e.g. on fly.io), so fix that before dropping to an unprivileged user
if [ "$(id -u)" = 0 ]; then
    chown -R node:node data
    chmod 700 data
    exec setpriv --reuid=node --regid=node --init-groups "$@"
fi

exec "$@"
