"""API の型。変更するときは frontend/src/types.ts も必ず同時に直す。"""

from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, Field


class SourceParagraph(BaseModel):
    id: int
    source: str
    page: int  # 0 始まりのページ番号
    bbox: list[float]  # 段落の位置 [x0, y0, x1, y1]。単位は pt、ページの左上が原点


class PageSize(BaseModel):
    width: float  # pt
    height: float


class PrepareResponse(BaseModel):
    target_lang: str
    pages: list[PageSize]  # 全ページ（訳す段落がないページも含む）
    paragraphs: list[SourceParagraph]


class ExportParagraph(BaseModel):
    """訳文 PDF に入れる1段落（/api/export-pdf の paragraphs の要素）。"""

    page: int  # 0 始まりのページ番号
    bbox: list[float]  # prepare が返した段落の位置
    translation: str


class HistoryPair(BaseModel):
    source: str
    translation: str


# 1回にまとめて訳す段落数の上限（画面は16段落ずつ送る。多すぎるとメモリと1回の待ち時間が増える）
MAX_BATCH = 32


class TranslateBatchRequest(BaseModel):
    texts: list[str] = Field(..., min_length=1, max_length=MAX_BATCH)  # 原文の段落
    target_lang: str


class TranslateBatchResponse(BaseModel):
    translations: list[str]  # texts と同じ順


class TranslateParagraphRequest(BaseModel):
    text: str
    target_lang: str
    history: list[HistoryPair] = []  # 直前の段落の原文と訳（訳語・文体をそろえるため）


class TranslateParagraphResponse(BaseModel):
    translation: str


class SummarizeRequest(BaseModel):
    target_lang: str
    paragraphs: list[str]  # 原文の段落


class SummarizeResponse(BaseModel):
    summary: str  # [研究背景]〜[結論] の6項目。各項目は「- 」の箇条書き


class ExplainRequest(BaseModel):
    term: str
    target_lang: str
    contexts: list[str]  # 選んだ語が出てくる段落（原文。訳があれば添える）


class ExplainSource(BaseModel):
    """説明のために調べた資料（説明の中の [n] は sources の n 番目）"""

    kind: str  # "wikipedia" か "paper"（OpenAlex で見つけた論文）
    title: str
    url: str


class ExplainResponse(BaseModel):
    term: str
    explanation: str
    sources: list[ExplainSource] = []


class HealthResponse(BaseModel):
    status: str
    mock: bool
    # 翻訳した論文をサーバー（SQLite）に保存するか。False なら画面がブラウザに保存する
    library: bool = False


# ---------- 翻訳した論文の保存（/api/library。手元の Mac で動かすときだけ） ----------


class TermRecord(BaseModel):
    """説明を取得した語（画面の TermEntry と同じ形）"""

    term: str
    status: str
    explanation: str
    contexts: list[str]
    sources: list[ExplainSource] = []  # 調べた資料（リサーチ機能より前に保存した語には無い）


class LibraryPaper(BaseModel):
    id: str
    name: str  # 元の PDF のファイル名
    url: str  # URL から読み込んだときの元のページ（アップロードなら空）
    created_at: int  # ms
    updated_at: int
    doc: PrepareResponse
    # Python 3.9 の pydantic は `str | None` を評価できないので Optional を使う
    translations: list[Optional[str]]  # noqa: UP045  段落の id 順。未翻訳は null
    summary: str  # 取得できていなければ空
    terms: list[TermRecord]


class LibraryUpdateRequest(BaseModel):
    translations: list[Optional[str]]  # noqa: UP045
    summary: str
    terms: list[TermRecord]


class LibraryPaperSummary(BaseModel):
    """一覧用の1件（訳の本文は含めない）"""

    id: str
    name: str
    url: str
    target_lang: str
    created_at: int
    updated_at: int
    pages: int
    paragraphs: int
    translated: int  # 訳し終えた段落の数
    has_summary: bool
    terms: list[str]  # 説明した語
    pdf_bytes: int
    data_bytes: int  # 段落・訳・要約・説明の大きさ


class LibraryListResponse(BaseModel):
    papers: list[LibraryPaperSummary]  # 新しい順
    path: str  # 保存しているファイルの場所
    bytes: int  # そのファイルの大きさ
