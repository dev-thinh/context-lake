#!/usr/bin/env bash
# Dedicated development cluster. No TCP listener. Keep data across restarts.
set -eu
umask 077
base="$PWD/.itsm"
mkdir -p "$base/private"
chmod 700 "$base/private"
pgroot="$base/pg"
if [ "$(id -u)" = 0 ]; then
  chmod 711 "$base"
  if [ ! -d "$pgroot" ]; then install -d -o nobody -m 700 "$pgroot"; fi
  pguser(){ runuser -u nobody -- env LD_LIBRARY_PATH="${LD_LIBRARY_PATH:-}" "$@"; }
else
  mkdir -p "$pgroot"
  pguser(){ "$@"; }
fi
if [ "${1:-start}" = stop ]; then
  pguser pg_ctl -D "$pgroot/db" -m fast -w stop
  exit
fi
if [ ! -f "$pgroot/db/PG_VERSION" ]; then
  node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))" > "$base/private/key"
  pguser tee "$pgroot/init.key" < "$base/private/key" >/dev/null
  pguser initdb -D "$pgroot/db" -U postgres --no-locale --encoding=UTF8 -A scram-sha-256 --pwfile="$pgroot/init.key" >/dev/null
  pguser unlink "$pgroot/init.key"
fi
if ! pguser pg_ctl -D "$pgroot/db" status >/dev/null; then
  pguser pg_ctl -D "$pgroot/db" -l "$pgroot/log" -o "-c jit=off -k $pgroot -h ''" -w start
fi
