#!/bin/bash
# Apple Silicon の Mac で PaperNavi を本物の翻訳（PLaMo 3 Translate）で起動する。
# 初回は Python の環境作り（約1GB）とモデルのダウンロード（約6GB）で数分かかる。
# 起動したら http://localhost:8000 を開く。止めるときは Ctrl+C。
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-8000}"
VENV=backend/.venv-mac

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "ポート $PORT はすでに使われています（MOCK のサーバーが動いていれば止めてください）。" >&2
  echo "別のポートで起動するには: PORT=8001 ./start-mac.sh" >&2
  exit 1
fi

# 1. Python の環境（transformers 5.x は Python 3.10 以上）
if [ ! -x "$VENV/bin/python" ]; then
  PY=""
  for c in python3.12 python3.11 python3.13 python3.10; do
    if command -v "$c" >/dev/null 2>&1; then PY="$c"; break; fi
  done
  if [ -z "$PY" ]; then
    echo "Python 3.10 以上が見つかりません。例: brew install python@3.12" >&2
    exit 1
  fi
  echo "== Python の環境を作ります（$PY）"
  "$PY" -m venv "$VENV"
  "$VENV/bin/pip" install -q --upgrade pip
fi
"$VENV/bin/pip" install -q -r backend/requirements-mac.txt

# 2. 画面をビルドする（サーバーが http://localhost:$PORT で一緒に配信する）
echo "== 画面をビルドします"
(cd frontend && { [ -d node_modules ] || npm install --no-audit --no-fund; } && npm run build >/dev/null)

# 3. サーバー起動。モデルは起動直後から裏で読み込む（初回はダウンロードも）
echo "== http://localhost:$PORT を開いてください（止めるときは Ctrl+C）"
(for _ in $(seq 1 60); do
  if curl -s -o /dev/null "http://127.0.0.1:$PORT/api/health"; then open "http://localhost:$PORT"; break; fi
  sleep 1
done) &
cd backend
# 翻訳した論文はこの Mac の SQLite に保存する（~/Library/Application Support/PaperNavi/papernavi.sqlite3）
MOCK=0 PAPERNAVI_LIBRARY=1 exec ".venv-mac/bin/uvicorn" app.main:app --host 127.0.0.1 --port "$PORT"
