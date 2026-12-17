"""読み手が選んだ語を説明する。（担当: 市川。リサーチ部分は寺田）

1. Gemini に検索語を2つ作らせる（論文での英語の言い方と、Wikipedia で引く一般的な概念名）
2. research.py で Wikipedia と OpenAlex（論文）を調べる
3. 調べた資料・Gemini の知識・その語が出てくる段落（画面から受け取る。原文と、あれば訳）をもとに、
   「一般的な意味」と「この論文での使われ方」を説明させる。
   資料を根拠にした文には [1] などの番号を付けさせ、引用された資料だけを番号を振り直して返す

以前は段落だけを根拠にしていたため、タイトルにしか出てこない語などは「分からない」としか言えなかった。
"""

from __future__ import annotations

import re
from typing import Any

from app.config import use_llm_mock
from app.services import llm, research
from app.services.summarize import LANG_NAMES

SYSTEM = """あなたは学術論文の読解を助ける専門家です。
読み手が論文中で分からなかった語を、{lang} で説明してください。
次の2つを、この順に、空行で区切って書きます。

1. 一般的な意味（2〜4文）: その分野を知らない人にも分かるように。
   調べた資料とあなたの知識をもとにする。
   資料を根拠にした文の末尾には [1] のように資料の番号を付ける。
   語と関係のない資料は使わない
2. この論文での使われ方（1〜3文）: 論文の段落をもとにする。段落から分からないことは推測せず、
   「この論文での具体的な使われ方は、この段落からは分からない」という趣旨を1文で書く

前置き・見出し・箇条書きは書かない。"""

QUERY_SYSTEM = """論文中の語を英語の資料で調べるための検索語を作ります。
次の2行だけを返してください。
1行目: その語の、論文での英語の言い方（段落に英語の原文があれば、その言い方をそのまま使う）
2行目: 百科事典（Wikipedia）で引くときの、その語の土台になる一般的な概念名（1行目と同じでもよい）
例: 語が「ベイズ混合ホークスモデル」なら
Bayesian mixture Hawkes model
Hawkes process
番号・説明・引用符は付けません。"""

CITE_RE = re.compile(r"\[(\d+(?:\s*[,、]\s*\d+)*)\]")


def _queries(term: str, contexts: list[str], api_key: str | None) -> tuple[str, str]:
    """(論文での英語の言い方, Wikipedia で引く概念名)"""
    passages = "\n\n".join(contexts[:2])
    out = llm.generate(
        QUERY_SYSTEM, f"語: {term}\n\n段落:\n{passages}", max_tokens=64, api_key=api_key
    )
    lines = [x.strip().strip("\"'「」") for x in (out or "").splitlines() if x.strip()]
    paper = lines[0] if lines else term
    return paper, (lines[1] if len(lines) > 1 else paper)


def _keep_cited(text: str, sources: list[dict]) -> tuple[str, list[dict]]:
    """説明の中で引用された資料だけを残し、出てきた順に [1] から番号を振り直す"""
    order: list[int] = []
    for m in CITE_RE.finditer(text):
        for n in re.split(r"\s*[,、]\s*", m.group(1)):
            i = int(n) - 1
            if 0 <= i < len(sources) and i not in order:
                order.append(i)
    new = {old: k + 1 for k, old in enumerate(order)}

    def renumber(m: re.Match) -> str:
        nums = [int(n) - 1 for n in re.split(r"\s*[,、]\s*", m.group(1))]
        kept = [str(new[i]) for i in nums if i in new]
        return f"[{', '.join(kept)}]" if kept else ""

    return CITE_RE.sub(renumber, text), [sources[i] for i in order]


def explain_term(
    term: str, target_lang: str, contexts: list[str], api_key: str | None = None
) -> dict[str, Any]:
    """{"explanation": 説明, "sources": [{kind, title, url}]（説明中の [n] は n 番目）} を返す。
    Gemini は2回呼ぶ（検索語づくりと説明）"""
    if use_llm_mock(api_key):
        return {
            "explanation": (
                f"（ダミー説明）「{term}」は本文中で {len(contexts)} 段落に出てくる語です。"
            ),
            "sources": [],
        }
    sources = research.search(*_queries(term, contexts, api_key))
    system = SYSTEM.format(lang=LANG_NAMES.get(target_lang, target_lang))
    kinds = {"wikipedia": "Wikipedia", "paper": "論文"}
    found = "\n\n".join(
        f"[{i + 1}] {s['title']}（{kinds.get(s['kind'], s['kind'])}）\n{s['text']}"
        for i, s in enumerate(sources)
    )
    passages = "\n\n".join(f"段落{i + 1}:\n{c}" for i, c in enumerate(contexts))
    user = (
        f"分からなかった語: {term}\n\n"
        f"調べた資料:\n{found or '（見つからなかった）'}\n\n"
        f"論文の段落（この語が出てくるところ）:\n{passages or '（なし）'}"
    )
    text = llm.generate(system, user, max_tokens=1024, api_key=api_key)
    text, cited = _keep_cited(text, sources)
    return {
        "explanation": text,
        "sources": [{k: s[k] for k in ("kind", "title", "url")} for s in cited],
    }
