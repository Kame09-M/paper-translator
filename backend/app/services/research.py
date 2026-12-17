"""用語の説明のために、無料・キーなしで使える公開の資料を調べる。

- Wikipedia（英語版）: 一般的な意味。
  検索（/w/rest.php/v1/search/page）→ 上位ページの要約（/api/rest_v1/page/summary）
- OpenAlex: その語を扱う論文のタイトルと要旨（/works?search=）。キーなしでも使える
  （1日の上限あり。応答ヘッダー x-ratelimit-remaining で残りが分かる。2026-12 に確認）
arXiv と Semantic Scholar の API は、キーなしだと 429（回数制限）で断られることが多かったので
使わない。

送るのは検索する語だけで、論文の本文は送らない。どれかが失敗・時間切れでも、取れたものだけ返す
（何も取れなければ、説明は Gemini の知識と論文の段落だけで書く）。
"""

from __future__ import annotations

import json
import re
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from typing import Any

# Wikimedia の決まりで、何のためのアクセスか分かる User-Agent を付ける（個人の連絡先は入れない）
USER_AGENT = "PaperNavi/0.1 (university class project; explains terms in papers)"
TIMEOUT = 8  # 秒
WIKI_PAGES = 2  # 1つの検索語あたり
PAPERS = 3
MAX_TEXT = 700  # 1つの資料から Gemini に渡す文字数
MAX_SOURCES = 6


def _get_json(url: str) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as res:
        return json.loads(res.read())


def _clip(text: str) -> str:
    text = " ".join(text.split())
    return text if len(text) <= MAX_TEXT else text[:MAX_TEXT] + "…"


WORD_RE = re.compile(r"[a-z0-9]+")
STOPWORDS = {"a", "an", "the", "of", "for", "and", "in", "on", "to", "with", "by"}


def _words(text: str) -> set[str]:
    words = {w for w in WORD_RE.findall(text.lower()) if w not in STOPWORDS}
    return words | {w[:-1] for w in words if w.endswith("s") and len(w) > 3}  # 複数形もそろえる


def wikipedia(query: str) -> list[dict[str, str]]:
    """タイトルが検索語と1語も重ならないページは捨てる（全文検索なので、長い語だと無関係なページが来る）"""
    found = _get_json(
        "https://en.wikipedia.org/w/rest.php/v1/search/page?"
        + urllib.parse.urlencode({"q": query, "limit": WIKI_PAGES})
    )
    out = []
    for page in found.get("pages", []):
        if not _words(page.get("title", page["key"]).replace("_", " ")) & _words(query):
            continue
        key = urllib.parse.quote(page["key"], safe="")
        summary = _get_json(f"https://en.wikipedia.org/api/rest_v1/page/summary/{key}")
        if summary.get("type") == "disambiguation" or not summary.get("extract"):
            continue
        out.append(
            {
                "kind": "wikipedia",
                "title": summary.get("title", page.get("title", "")),
                "url": summary.get("content_urls", {}).get("desktop", {}).get("page", ""),
                "text": _clip(summary["extract"]),
            }
        )
    return out


def _abstract(inverted: dict[str, list[int]] | None) -> str:
    """OpenAlex の要旨（語 → 出てくる位置の一覧）を文に戻す"""
    if not inverted:
        return ""
    words: dict[int, str] = {}
    for word, positions in inverted.items():
        for p in positions:
            words[p] = word
    return " ".join(words[i] for i in sorted(words))


def openalex(query: str) -> list[dict[str, str]]:
    found = _get_json(
        "https://api.openalex.org/works?"
        + urllib.parse.urlencode(
            {
                "search": query,
                "per-page": PAPERS,
                "select": "id,doi,title,publication_year,abstract_inverted_index",
            }
        )
    )
    out = []
    for work in found.get("results", []):
        abstract = _abstract(work.get("abstract_inverted_index"))
        if not work.get("title") or not abstract:
            continue
        year = work.get("publication_year")
        out.append(
            {
                "kind": "paper",
                "title": f"{work['title']} ({year})" if year else work["title"],
                "url": work.get("doi") or work.get("id", ""),
                "text": _clip(abstract),
            }
        )
    return out


def search(paper_query: str, concept_query: str = "") -> list[dict[str, str]]:
    """Wikipedia（概念名と論文での言い方）と OpenAlex（論文での言い方）を並行して調べ、
    重複を除いて返す（Wikipedia が先）。"""
    wiki = [q for q in dict.fromkeys([concept_query, paper_query]) if q]
    jobs = [(wikipedia, q) for q in wiki] + [(openalex, paper_query)]

    def run(job: tuple) -> list[dict[str, str]]:
        fn, q = job
        try:
            return fn(q)
        except Exception:  # noqa: BLE001  調べられなくても説明は出す
            return []

    with ThreadPoolExecutor(max_workers=len(jobs) or 1) as pool:
        results = list(pool.map(run, jobs))
    out, seen = [], set()
    for items in results:
        for s in items:
            if s["url"] and s["url"] not in seen:
                seen.add(s["url"])
                out.append(s)
    return out[:MAX_SOURCES]
