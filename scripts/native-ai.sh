# Sourced by native.sh while holding the per-devbox process lock.
ai_dir="$PWD/.itsm/llama"
ai_model="$PWD/artifacts/models/Qwen3-0.6B-Q8_0.gguf"
ai_socket="$PWD/$dir/llama.sock"
ai_running() {
  [[ -s "$dir/llama.pid" ]] || return 1
  local p
  p=$(cat "$dir/llama.pid")
  [[ "$p" =~ ^[0-9]+$ && "$(readlink "/proc/$p/exe")" == "$ai_dir/llama-server" &&
    "$(readlink "/proc/$p/cwd")" == "$PWD" ]]
}
ai_ready() {
  ai_running && curl --noproxy '*' --unix-socket "$ai_socket" --max-time 2 -fsS http://localhost/health >/dev/null 2>&1
}
ai_stop() {
  if ai_running; then
    kill -TERM "$(cat "$dir/llama.pid")"
    for i in {1..100}; do ai_running || break; sleep 0.1; done
    if ai_running; then echo 'LLM still running' >&2; return 1; fi
  fi
  if [[ -S "$ai_socket" ]]; then unlink "$ai_socket"; fi
  if [[ -f "$dir/llama.pid" ]]; then unlink "$dir/llama.pid"; fi
}
ai_start() {
  if ! ai_running; then
    if [[ ! -x "$ai_dir/llama-server" || ! -s "$ai_model" ]]; then
      echo 'Missing llama-server or Qwen3 model. See docs/guides/native.md' >&2
      return 1
    fi
    ai_stop
    LD_LIBRARY_PATH="$ai_dir:$ai_dir/usr/lib/x86_64-linux-gnu:$LD_LIBRARY_PATH" \
      nohup setsid "$ai_dir/llama-server" -m "$ai_model" --host "$ai_socket" \
      -c 4096 -np 1 -t 4 -tb 4 --jinja --reasoning off \
      --no-webui --log-verbosity 1 >"$dir/llama.log" 2>&1 </dev/null 9>&- &
    echo "$!" >"$dir/llama.pid"
  fi
  for i in {1..60}; do
    if ai_ready; then echo 'Qwen3 0.6B ready (CPU, 4 threads)'; return 0; fi
    sleep 1
  done
  echo "LLM unavailable. Check $dir/llama.log" >&2
  return 1
}
