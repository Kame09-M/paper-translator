"""API の型。変更するときは frontend/src/types.ts も必ず同時に直す。"""

from __future__ import annotations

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


class ExplainResponse(BaseModel):
    term: str
    explanation: str


class HealthResponse(BaseModel):
    status: str
    mock: bool
