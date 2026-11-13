#!/bin/zsh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd -P)"
RUNTIME="$ROOT/runtime"
BINARY="$ROOT/server/target/release/wanwuyouying-server"
PID_FILE="$RUNTIME/game.pid"
PORT="${PORT:-4320}"
URL="http://127.0.0.1:$PORT"
RESTART=0
OPEN_BROWSER=1

for arg in "$@"; do
  case "$arg" in
    --restart) RESTART=1 ;;
    --no-open) OPEN_BROWSER=0 ;;
    --help|-h) print '用法：启动游戏.command [--restart] [--no-open]'; exit 0 ;;
    *) print -u2 "未知参数：$arg"; exit 2 ;;
  esac
done
[[ "$PORT" == <1-65535> ]] || { print -u2 'PORT 必须在 1 至 65535 之间。'; exit 2; }

export PATH="$HOME/.cargo/bin:$PATH"
export PORT WANWU_ROOT="$ROOT"
for tool in node npm cargo python3 curl lsof; do
  command -v "$tool" >/dev/null || { print -u2 "缺少启动依赖：$tool"; exit 1; }
done
mkdir -p "$RUNTIME"

healthy() {
  curl --noproxy '*' -fsS --max-time 2 "$URL/api/health" 2>/dev/null |
    python3 -c 'import json,sys; sys.exit(json.load(sys.stdin).get("project") != "wanwuyouying")' 2>/dev/null
}

finish() {
  print "万物有应 · $URL"
  if ((OPEN_BROWSER)); then open "$URL"; fi
}

if [[ -f "$PID_FILE" ]]; then
  pid="$(<"$PID_FILE")"
  [[ "$pid" == <1-> ]] || { print -u2 '运行 PID 记录无效。'; exit 1; }
  if kill -0 "$pid" 2>/dev/null; then
    [[ "$(ps -p "$pid" -o command=)" == "$BINARY" ]] ||
      { print -u2 'PID 属于其他进程。'; exit 1; }
    if ((!RESTART)) && healthy; then finish; exit 0; fi
    if ((!RESTART)); then
      print -u2 '项目进程已运行，请核对端口或用 --restart 重启。'
      exit 1
    fi
  fi
fi

if [[ ! -d "$ROOT/client/node_modules" ]]; then npm ci --prefix "$ROOT/client"; fi
npm run build --prefix "$ROOT/client"
CARGO_TARGET_DIR="$ROOT/server/target" cargo build --locked --release --manifest-path "$ROOT/server/Cargo.toml"

if [[ -n "${pid:-}" ]] && kill -0 "$pid" 2>/dev/null; then
  [[ "$(ps -p "$pid" -o command=)" == "$BINARY" ]] ||
    { print -u2 'PID 已属于其他进程。'; exit 1; }
  kill -TERM "$pid"
  for _ in {1..40}; do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.25
  done
  if kill -0 "$pid" 2>/dev/null; then print -u2 '原服务仍在运行。'; exit 1; fi
fi
if lsof -nP -tiTCP:"$PORT" -sTCP:LISTEN >/dev/null; then
  print -u2 "端口 $PORT 已被占用。"
  exit 1
fi

pid="$(python3 - "$BINARY" "$RUNTIME/server.log" <<'PYTHON'
import subprocess
import sys

with open(sys.argv[2], "ab", buffering=0) as log:
    process = subprocess.Popen(
        [sys.argv[1]], stdin=subprocess.DEVNULL, stdout=log,
        stderr=subprocess.STDOUT, start_new_session=True,
    )
print(process.pid)
PYTHON
)"
print -r -- "$pid" > "$PID_FILE"
for _ in {1..40}; do
  if healthy; then finish; exit 0; fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 0.25
done
print -u2 "服务未就绪。查看 $RUNTIME/server.log"
exit 1
