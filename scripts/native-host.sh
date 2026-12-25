#!/usr/bin/env bash
# The SSH host shares ~/work with /work in the Podman devbox.
set -euo pipefail
action=${1:-start}
proxy=20107
container() {
  podman exec -w /work/context-lake -e "LAKE_NATIVE_PROXY=$proxy" devbox bash scripts/native.sh "$1"
}
ready() {
  curl --noproxy '*' -fsS --max-time 3 "http://127.0.0.1:$proxy/ready" >/dev/null
}

case "$action" in
  status) container status; ready; echo "SSH proxy ready on $proxy"; exit ;;
  start|login) ;;
  *) container "$action"; exit ;;
esac
if [[ $(podman inspect --format '{{.State.Running}}' devbox) != true ]]; then
  podman start devbox >/dev/null
fi
# Refuse to expose the API through a publicly published Podman port.
if [[ $(podman port devbox "$proxy/tcp") != "127.0.0.1:$proxy" ]]; then
  echo "Expected devbox port $proxy published on loopback only" >&2
  exit 1
fi
login=$(container login | tail -n 1)
ready
echo "SSH proxy ready. Forward Windows 127.0.0.1:18787 to SSH 127.0.0.1:$proxy"
if [[ -t 1 || "$action" == login ]]; then
  [[ "$login" =~ ^http://127\.0\.0\.1:[0-9]+/(#.+)$ ]] || exit 1
  printf 'http://127.0.0.1:18787/%s\n' "${BASH_REMATCH[1]}"
fi
