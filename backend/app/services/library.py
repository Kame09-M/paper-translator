"""翻訳した論文の保存（SQLite）。

手元の Mac でサーバーを動かすとき（start-mac.sh が PAPERNAVI_LIBRARY=1 にする）に使う。
ファイル1つ（papernavi.sqlite3）に、元の PDF・段落・訳・要約・説明した語を論文ごとに保存する。
Colab は止めるとファイルが消え、URL が公開されているので使わない
（そのときは画面がブラウザの IndexedDB に保存する）。
"""

from __future__ import annotations

import json
import os
import sqlite3
import sys
import time
import uuid
from contextlib import closing
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS papers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,          -- 元の PDF のファイル名
    url TEXT NOT NULL,           -- URL から読み込んだときの元のページ（アップロードなら空）
    target_lang TEXT NOT NULL,
    created_at INTEGER NOT NULL, -- ms（画面の Date.now() と同じ）
    updated_at INTEGER NOT NULL,
    doc TEXT NOT NULL,           -- prepare の結果（JSON）
    translations TEXT NOT NULL,  -- 段落の id 順の訳（JSON。未翻訳は null）
    summary TEXT NOT NULL,       -- 取得できていなければ空
    terms TEXT NOT NULL          -- 説明を取得できた語（JSON）
);
CREATE TABLE IF NOT EXISTS pdfs (
    id TEXT PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
    data BLOB NOT NULL
);
"""


def enabled() -> bool:
    return os.environ.get("PAPERNAVI_LIBRARY", "0") == "1"


def data_dir() -> Path:
    """保存先のフォルダ。PAPERNAVI_DATA_DIR があればそこ、無ければ OS の標準の場所。"""
    if os.environ.get("PAPERNAVI_DATA_DIR"):
        return Path(os.environ["PAPERNAVI_DATA_DIR"]).expanduser()
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "PaperNavi"
    return Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "papernavi"


def db_path() -> Path:
    return data_dir() / "papernavi.sqlite3"


def _connect() -> sqlite3.Connection:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")  # 書き込み中でも一覧を読める
    conn.executescript(SCHEMA)
    return conn


def _now() -> int:
    return int(time.time() * 1000)


def add(pdf: bytes, name: str, url: str, doc: dict[str, Any]) -> dict[str, Any]:
    """新しく読み込んだ論文を保存し、保存した1件（PDF 以外）を返す。訳はすべて未翻訳。"""
    paper_id = uuid.uuid4().hex
    now = _now()
    translations = [None] * len(doc.get("paragraphs", []))
    with closing(_connect()) as conn, conn:
        conn.execute(
            "INSERT INTO papers VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                paper_id,
                name,
                url,
                doc.get("target_lang", ""),
                now,
                now,
                json.dumps(doc, ensure_ascii=False),
                json.dumps(translations),
                "",
                "[]",
            ),
        )
        conn.execute("INSERT INTO pdfs VALUES (?, ?)", (paper_id, pdf))
    record = get(paper_id)
    assert record is not None
    return record


def update(
    paper_id: str,
    translations: list[str | None],
    summary: str,
    terms: list[dict[str, Any]],
) -> bool:
    """訳・要約・説明した語を上書きする。その id が無ければ False。"""
    with closing(_connect()) as conn, conn:
        cur = conn.execute(
            "UPDATE papers SET translations = ?, summary = ?, terms = ?, updated_at = ? "
            "WHERE id = ?",
            (
                json.dumps(translations, ensure_ascii=False),
                summary,
                json.dumps(terms, ensure_ascii=False),
                _now(),
                paper_id,
            ),
        )
        return cur.rowcount == 1


def _record(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "url": row["url"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "doc": json.loads(row["doc"]),
        "translations": json.loads(row["translations"]),
        "summary": row["summary"],
        "terms": json.loads(row["terms"]),
    }


def get(paper_id: str) -> dict[str, Any] | None:
    with closing(_connect()) as conn:
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    return _record(row) if row else None


def get_pdf(paper_id: str) -> bytes | None:
    with closing(_connect()) as conn:
        row = conn.execute("SELECT data FROM pdfs WHERE id = ?", (paper_id,)).fetchone()
    return bytes(row["data"]) if row else None


def list_summaries() -> list[dict[str, Any]]:
    """一覧用（新しい順）。訳の本文は返さず、数や大きさだけ返す。"""
    with closing(_connect()) as conn:
        rows = conn.execute(
            "SELECT p.*, length(f.data) AS pdf_bytes FROM papers p "
            "LEFT JOIN pdfs f ON f.id = p.id ORDER BY p.updated_at DESC"
        ).fetchall()
    out = []
    for row in rows:
        doc = json.loads(row["doc"])
        translations = json.loads(row["translations"])
        terms = json.loads(row["terms"])
        out.append(
            {
                "id": row["id"],
                "name": row["name"],
                "url": row["url"],
                "target_lang": row["target_lang"],
                "created_at": row["created_at"],
                "updated_at": row["updated_at"],
                "pages": len(doc.get("pages", [])),
                "paragraphs": len(translations),
                "translated": sum(t is not None for t in translations),
                "has_summary": bool(row["summary"]),
                "terms": [t.get("term", "") for t in terms],
                "pdf_bytes": row["pdf_bytes"] or 0,
                "data_bytes": sum(
                    len(row[k].encode()) for k in ("doc", "translations", "summary", "terms")
                ),
            }
        )
    return out


def delete(paper_id: str) -> bool:
    with closing(_connect()) as conn, conn:
        return conn.execute("DELETE FROM papers WHERE id = ?", (paper_id,)).rowcount == 1


def delete_all() -> int:
    with closing(_connect()) as conn, conn:
        n = conn.execute("DELETE FROM papers").rowcount
    with closing(_connect()) as conn:
        conn.execute("VACUUM")  # 消した分のファイルの大きさを戻す
    return n


def info() -> dict[str, Any]:
    """保存先の場所とファイルの大きさ（WAL のファイルも含む）。"""
    path = db_path()
    files = [path, path.with_name(path.name + "-wal")]
    return {"path": str(path), "bytes": sum(f.stat().st_size for f in files if f.exists())}
