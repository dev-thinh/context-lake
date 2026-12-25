#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
if [[ "$PWD" == "$HOME/work/context-lake" && ! -e /run/.containerenv ]] && command -v podman >/dev/null; then
  exec bash scripts/native-host.sh "$@"
fi
runtime="$PWD/.itsm/runtime/usr"
export PATH="$runtime/bin:$runtime/lib/postgresql/17/bin:$PATH"
export LD_LIBRARY_PATH="$runtime/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
dir=.itsm/private
mkdir -p "$dir"
chmod 700 "$dir"
exec 9>"$dir/native.lock"
flock -w 90 9
source scripts/native-ai.sh
api=${LAKE_NATIVE_PORT:-8787}
worker=${LAKE_NATIVE_WORKER_PORT:-8789}
running() {
  [[ -s "$dir/api.pid" ]] || return 1
  pid=$(cat "$dir/api.pid")
  [[ "$pid" =~ ^[0-9]+$ && -r "/proc/$pid/cmdline" ]] &&
    [[ "$(readlink /proc/$pid/cwd)" == "$PWD" ]] &&
    grep -aqx 'scripts/local.ts' < <(tr '\0' '\n' <"/proc/$pid/cmdline") &&
    grep -aqx -- '--native' < <(tr '\0' '\n' <"/proc/$pid/cmdline")
}
proxy_running() {
  [[ -s "$dir/proxy.pid" ]] || return 1
  proxy_pid=$(cat "$dir/proxy.pid")
  [[ "$proxy_pid" =~ ^[0-9]+$ && "$(readlink /proc/$proxy_pid/cwd)" == "$PWD" ]] &&
    grep -aqx 'scripts/native-proxy.ts' < <(tr '\0' '\n' <"/proc/$proxy_pid/cmdline")
}
ready() {
  curl --noproxy '*' -fsS --max-time 3 "http://127.0.0.1:$1/ready" >/dev/null 2>&1
}
case "${1:-start}" in
  ai-stop)
    if [[ -f "$dir/ai.enabled" ]]; then unlink "$dir/ai.enabled"; fi
    ai_stop; exit ;;
  ai) ai_start; touch "$dir/ai.enabled" ;;
  stop)
    if proxy_running; then kill -TERM "$proxy_pid"; fi
    ai_stop
    if running; then
      kill -TERM "$pid"
      for i in {1..100}; do running || break; sleep 0.1; done
      if running; then echo 'API still running' >&2; exit 1; fi
    fi
    if [[ -S "$dir/ui.sock" ]]; then unlink "$dir/ui.sock"; fi
    for file in proxy.pid api.pid login-url; do
      if [[ -f "$dir/$file" ]]; then unlink "$dir/$file"; fi
    done
    if [[ -f .itsm/pg/db/postmaster.pid ]]; then bash scripts/itsm-db.sh stop; fi
    exit ;;
  status)
    if ! running; then echo 'Native stopped'; exit 1; fi
    ready "$api" && ready "$worker" || { echo 'Native not ready'; exit 1; }
    echo "API $api and worker $worker ready (PID $pid)"
    if ai_ready; then echo "LLM Qwen3 0.6B ready"; elif [[ -f "$dir/ai.enabled" ]]; then echo "LLM unavailable"; else echo "LLM off"; fi
    exec node scripts/native-client.ts status ;;
  start|login|verify|sync) ;;
  *) exit 2 ;;
esac
if ! running; then
  if [[ -f "$dir/identity.json" && ! -f .itsm/pg/db/PG_VERSION ]]; then
    echo 'Existing ITSM cluster missing' >&2; exit 1
  fi
  if [[ -f "$dir/ai.enabled" ]] && ! ai_running; then ai_start || echo "Starting without LLM" >&2; fi
  node scripts/model.ts
  bash scripts/itsm-db.sh start 9>&-
  if [[ -f "$dir/login-url" ]]; then unlink "$dir/login-url"; fi
  nohup setsid node scripts/local.ts --native >"$dir/api.log" 2>&1 </dev/null 9>&- &
  pid=$!
  echo "$pid" >"$dir/api.pid"
  for i in {1..90}; do
    kill -0 "$pid" 2>/dev/null || break
    if [[ -s "$dir/login-url" ]] && ready "$api" && ready "$worker"; then break; fi
    sleep 1
  done
fi
if ! running || ! ready "$api" || ! ready "$worker" || [[ ! -s "$dir/login-url" ]]; then
  echo "Check $dir/api.log" >&2; exit 1
fi
if [[ -n "${LAKE_NATIVE_PROXY:-}" && "${1:-start}" == login ]]; then
  if ! proxy_running; then
    nohup setsid node scripts/native-proxy.ts >"$dir/proxy.log" 2>&1 </dev/null 9>&- &
    echo "$!" >"$dir/proxy.pid"
    for i in {1..30}; do
      sleep 0.1
      proxy_running || break
      ready "$LAKE_NATIVE_PROXY" && break
    done
  fi
  if ! proxy_running || ! ready "$LAKE_NATIVE_PROXY"; then
    echo "Check $dir/proxy.log" >&2; exit 1
  fi
fi
case "${1:-start}" in
  start|ai) echo "Native ready. Run pnpm native:login to open the web UI." ;;
  login|verify|sync)
    before=$(stat -c %i "$dir/login-url")
    kill -USR2 "$pid"
    for i in {1..50}; do
      if [[ "$(stat -c %i "$dir/login-url")" != "$before" ]]; then
        case "$1" in
          login) cat "$dir/login-url" ;;
          verify) exec node scripts/itsm-verify.ts 9>&- ;;
          sync) exec node scripts/native-client.ts sync 9>&- ;;
        esac
        exit
      fi
      sleep 0.1
    done
    echo 'Login renewal failed' >&2; exit 1 ;;
esac
