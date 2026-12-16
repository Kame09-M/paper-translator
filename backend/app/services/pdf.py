"""PDF から本文を段落ごとに、ページ番号と位置つきで取り出す。（担当: 寺田）

PyMuPDF のテキストブロックを段落とみなす。2段組の左右の列は別のブロックになり、
図・数式・見出しは訳さずに原文ページのまま見せる（画面が位置を使って訳を重ねる）。
"""

from __future__ import annotations

import html
import re
from dataclasses import dataclass

import fitz  # PyMuPDF


@dataclass
class Page:
    width: float
    height: float


@dataclass
class Paragraph:
    text: str
    page: int  # 0 始まり
    bbox: tuple[float, float, float, float]  # (x0, y0, x1, y1)。pt、左上原点


# 参考文献の見出し行（「References」「7 References」「Bibliography」など、その語だけの行）
REFERENCES_HEADING_RE = re.compile(r"^\s*(\d+\.?\s*)?(references|bibliography)\s*$", re.IGNORECASE)


WORD_RE = re.compile(r"[A-Za-z][a-z\-]+[,.;:]?")
EMAIL_RE = re.compile(r"\S+@\S+\.\w+")


def _is_prose(text: str) -> bool:
    """文章のブロックか。表・数式（英単語が半分未満）と著者欄（メールアドレス入りの短いもの）は訳さない。"""
    words = text.split()
    if sum(bool(WORD_RE.fullmatch(w)) for w in words) < len(words) / 2:
        return False
    return not (EMAIL_RE.search(text) and len(words) < 15)


def is_prose_block(raw: str) -> bool:
    """改行つきのブロックが訳すべき文章か。短い行が4行以上並ぶものは表とみなす。"""
    lines = [ln for ln in raw.strip().split("\n") if ln.strip()]
    if len(lines) >= 4 and sum(len(ln) for ln in lines) / len(lines) < 30:
        return False
    return _is_prose(_join_lines(raw))


def _join_lines(text: str) -> str:
    text = re.sub(r"-\n(\w)", r"\1", text)  # 行末ハイフンでの単語分割を戻す
    return re.sub(r"\s*\n\s*", " ", text).strip()


def _is_horizontal(block: dict) -> bool:
    """横書きのブロックか（arXiv の余白にある縦書きの ID などを除く）。"""
    return all(abs(line["dir"][1]) < 0.1 for line in block["lines"])


def _block_text(block: dict) -> str:
    return "\n".join("".join(span["text"] for span in line["spans"]) for line in block["lines"])


def _is_references_heading(raw: str) -> bool:
    lines = raw.strip().split("\n")
    head = lines[0]
    if head.strip().isdigit() and len(lines) >= 2:  # 「7\nReferences」のように番号が別の行のとき
        head = f"{head} {lines[1]}"
    return bool(REFERENCES_HEADING_RE.match(head))


@dataclass
class Block:
    bbox: tuple[float, float, float, float]
    raw: str  # 行ごとに改行で区切った文字列


SENTENCE_END_RE = re.compile(r"[.!?:]\)?$")


def merge_split_blocks(blocks: list[Block]) -> list[Block]:
    """途中で2つに分かれた段落をつなげる（PyMuPDF の版によって段落が途中で分かれるため）。

    前のブロックが文末記号で終わらず、すぐ下（行の高さの半分以内）に横位置の重なるブロックが
    続き、そのブロックが文章のときだけつなげる。見出しと本文、左右の列、表のキャプションと表はつなげない。
    """
    merged: list[Block] = []
    for block in blocks:
        prev = merged[-1] if merged else None
        if prev and not SENTENCE_END_RE.search(prev.raw.strip()):
            px0, py0, px1, py1 = prev.bbox
            x0, y0, x1, y1 = block.bbox
            line_height = (py1 - py0) / (prev.raw.strip().count("\n") + 1)
            close_below = 0 <= y0 - py1 <= line_height / 2 and x0 < px1 and x1 > px0
            if close_below and is_prose_block(block.raw):
                merged[-1] = Block(
                    bbox=(min(px0, x0), py0, max(px1, x1), max(py1, y1)),
                    raw=f"{prev.raw.rstrip()}\n{block.raw}",
                )
                continue
        merged.append(block)
    return merged


def extract_layout(pdf_bytes: bytes, min_chars: int = 40) -> tuple[list[Page], list[Paragraph]]:
    """ページの大きさと、訳す段落（テキスト・ページ番号・位置）を返す。

    - 短いブロック（見出し・ページ番号）と、文章でないブロック（表・数式・著者欄）は
      訳さないので含めない
    - 参考文献の見出し以降（参考文献リストと、その後ろの付録）は含めない
    """
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    pages: list[Page] = []
    paragraphs: list[Paragraph] = []
    for page_no, page in enumerate(doc):
        pages.append(Page(width=page.rect.width, height=page.rect.height))
        blocks = [
            Block(bbox=tuple(b["bbox"]), raw=_block_text(b))
            for b in page.get_text("dict")["blocks"]
            if b["type"] == 0 and b["lines"] and _is_horizontal(b)
        ]
        for block in merge_split_blocks(blocks):
            if _is_references_heading(block.raw):
                return pages + _remaining_pages(doc, page_no + 1), paragraphs
            text = _join_lines(block.raw)
            if len(text) >= min_chars and is_prose_block(block.raw):
                paragraphs.append(Paragraph(text=text, page=page_no, bbox=block.bbox))
    return pages, paragraphs


def _remaining_pages(doc: fitz.Document, start: int) -> list[Page]:
    return [Page(width=p.rect.width, height=p.rect.height) for p in list(doc)[start:]]


def extract_paragraphs(pdf_bytes: bytes) -> list[str]:
    return [p.text for p in extract_layout(pdf_bytes)[1]]


# 訳文の文字の大きさ（pt）。画面（frontend/src/PdfPages.tsx）と同じで、枠に入らなければ小さくする
EXPORT_FONT_PT = 10
EXPORT_CSS = (
    f"* {{font-family: serif; font-size: {EXPORT_FONT_PT}pt; line-height: 1.35; "
    "text-align: justify; color: #1f2328;}"
)


def render_translated(
    pdf_bytes: bytes, items: list[tuple[int, tuple[float, float, float, float], str]]
) -> bytes:
    """元の PDF の段落を訳文に置き換えた PDF を返す（ダウンロード用）。

    items は (ページ番号, 段落の位置, 訳文)。渡さなかった段落（未翻訳）と、図・表・数式・見出しは
    原文のまま残る。原文の文字は消してから訳文を入れるので、できた PDF で検索・コピーできるのは
    訳文だけになる。
    日本語・中国語・韓国語の文字は PyMuPDF に入っているフォントで出る。
    """
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    by_page: dict[int, list[tuple[fitz.Rect, str]]] = {}
    for page_no, bbox, text in items:
        if 0 <= page_no < len(doc) and text.strip():
            by_page.setdefault(page_no, []).append((fitz.Rect(bbox), text.strip()))
    for page_no, blocks in by_page.items():
        page = doc[page_no]
        for rect, _ in blocks:
            page.add_redact_annot(rect, fill=(1, 1, 1))
        # 段落に重なる図や罫線は消さない（消すのは文字だけ）
        page.apply_redactions(
            images=fitz.PDF_REDACT_IMAGE_NONE, graphics=fitz.PDF_REDACT_LINE_ART_NONE
        )
        for rect, text in blocks:
            page.insert_htmlbox(rect, html.escape(text), css=EXPORT_CSS, scale_low=0)
    doc.subset_fonts()  # 使った文字だけ残す（しないと CJK フォントが丸ごと入り 10 MB を超える）
    return doc.tobytes(garbage=3, deflate=True)
