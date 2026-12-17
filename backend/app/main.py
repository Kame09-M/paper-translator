"""API。翻訳は1段落ずつ呼ぶ（論文1本を1回で訳すと十数分かかり、cloudflared の接続が切れるため）。

画面側の流れ:
1. POST /api/prepare で段落（ページ番号・位置つき）を受け取る
2. POST /api/summarize を並行して呼ぶ（[研究背景]〜[結論] の要約）
3. POST /api/translate-batch に段落を16個ずつ順に送る（直前の段落は渡さない）
4. 読み手が語を選んだら POST /api/explain で説明する（Wikipedia と OpenAlex で調べ、資料も返す）
5. 「訳文PDFをダウンロード」で POST /api/export-pdf に元の PDF と訳を送り、訳を入れた PDF を受け取る

翻訳した論文の保存（手元の Mac で PAPERNAVI_LIBRARY=1 のとき。/api/health の library が true）:
- POST /api/library で PDF と prepare の結果を保存する
- 訳・要約・説明した語が増えるたびに PUT /api/library/{id} で上書きする
- GET /api/library で一覧、GET /api/library/{id} と /api/library/{id}/pdf で開く、DELETE で消す

URL から読むときは、先に GET /api/fetch-pdf で PDF を受け取り、1 の /api/prepare に渡す
（ブラウザからは CORS で多くの論文サイトの PDF を直接取れないため、サーバーが代わりに取る）
"""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, Form, Header, HTTPException, Query, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.config import is_mock
from app.schemas import (
    ExplainRequest,
    ExplainResponse,
    ExportParagraph,
    HealthResponse,
    LibraryListResponse,
    LibraryPaper,
    LibraryUpdateRequest,
    PageSize,
    PrepareResponse,
    SourceParagraph,
    SummarizeRequest,
    SummarizeResponse,
    TranslateBatchRequest,
    TranslateBatchResponse,
    TranslateParagraphRequest,
    TranslateParagraphResponse,
)
from app.services import explain, fetch, library, pdf, summarize, translate

app = FastAPI(title="paper-translator")

# 本番（MOCK=0）は起動直後から裏でモデルを読み込む
# （読み込み中に来た翻訳は、読み込みが終わるまで待つ）
threading.Thread(target=translate.preload, daemon=True).start()

if library.enabled():
    # 保存した論文を読めるので、手元の画面（localhost）からだけ呼べるようにする。
    # 全オリジンを許すと、ブラウザで開いた別のサイトから保存した論文を読まれ、消されうる
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=r"https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?",
        allow_methods=["*"],
        allow_headers=["*"],
    )
else:
    # フロントはローカル、API は Colab（cloudflared の URL）なので全オリジンを許可する
    app.add_middleware(
        CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"]
    )


@app.get("/api/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(status="ok", mock=is_mock(), library=library.enabled())


# ---------- 翻訳した論文の保存（SQLite） ----------

def _require_library() -> None:
    if not library.enabled():
        raise HTTPException(status_code=404, detail="このサーバーは論文を保存しません")


def _check_id(paper_id: str) -> None:
    if not (len(paper_id) == 32 and all(c in "0123456789abcdef" for c in paper_id)):
        raise HTTPException(status_code=404, detail="保存した論文が見つかりません")


@app.get("/api/library", response_model=LibraryListResponse)
def library_list() -> LibraryListResponse:
    _require_library()
    papers = library.list_summaries()
    info = library.info()
    return LibraryListResponse(papers=papers, path=info["path"], bytes=info["bytes"])


@app.post("/api/library", response_model=LibraryPaper)
def library_add(
    file: UploadFile = File(...),
    name: str = Form(...),
    url: str = Form(""),
    doc: str = Form(...),  # prepare の結果（JSON 文字列）
) -> LibraryPaper:
    _require_library()
    try:
        parsed = PrepareResponse.model_validate_json(doc)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"doc の形式が違います: {e}") from e
    record = library.add(file.file.read(), name, url, parsed.model_dump())
    return LibraryPaper(**record)


@app.get("/api/library/{paper_id}", response_model=LibraryPaper)
def library_get(paper_id: str) -> LibraryPaper:
    _require_library()
    _check_id(paper_id)
    record = library.get(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="保存した論文が見つかりません")
    return LibraryPaper(**record)


@app.get("/api/library/{paper_id}/pdf")
def library_pdf(paper_id: str) -> Response:
    _require_library()
    _check_id(paper_id)
    data = library.get_pdf(paper_id)
    if data is None:
        raise HTTPException(status_code=404, detail="保存した論文が見つかりません")
    return Response(content=data, media_type="application/pdf")


@app.put("/api/library/{paper_id}", status_code=204)
def library_update(paper_id: str, req: LibraryUpdateRequest) -> Response:
    _require_library()
    _check_id(paper_id)
    terms = [t.model_dump() for t in req.terms]
    if not library.update(paper_id, req.translations, req.summary, terms):
        raise HTTPException(status_code=404, detail="保存した論文が見つかりません")
    return Response(status_code=204)


@app.delete("/api/library/{paper_id}", status_code=204)
def library_delete(paper_id: str) -> Response:
    _require_library()
    _check_id(paper_id)
    library.delete(paper_id)
    return Response(status_code=204)


@app.delete("/api/library")
def library_delete_all() -> dict:
    _require_library()
    return {"deleted": library.delete_all()}


@app.post("/api/prepare", response_model=PrepareResponse)
async def prepare(file: UploadFile = File(...), target_lang: str = Form("ja")) -> PrepareResponse:
    data = await file.read()
    try:
        pages, paragraphs = pdf.extract_layout(data)
    except Exception as e:  # 壊れたPDFなど
        raise HTTPException(status_code=400, detail=f"PDF を読めませんでした: {e}") from e
    if not paragraphs:
        raise HTTPException(status_code=400, detail="PDF から本文を抽出できませんでした")

    return PrepareResponse(
        target_lang=target_lang,
        pages=[PageSize(width=p.width, height=p.height) for p in pages],
        paragraphs=[
            SourceParagraph(id=i, source=p.text, page=p.page, bbox=list(p.bbox))
            for i, p in enumerate(paragraphs)
        ],
    )


@app.get("/api/fetch-pdf")
def fetch_pdf(url: str = Query(..., max_length=2048)) -> Response:
    """論文の URL（arXiv の論文ページ、または PDF の URL）から PDF を取ってきて、そのまま返す。"""
    try:
        data, name = fetch.fetch_pdf(url)
    except fetch.FetchError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return Response(
        content=data,
        media_type="application/pdf",
        headers={"X-Filename": name, "Access-Control-Expose-Headers": "X-Filename"},
    )


@app.post("/api/export-pdf")
def export_pdf(file: UploadFile = File(...), paragraphs: str = Form(...)) -> Response:
    """元の PDF の段落を訳文に置き換えた PDF を返す。

    サーバーは PDF も訳も覚えていないので、画面が両方を送る。paragraphs は
    `[{page, bbox, translation}]` の JSON 文字列（訳し終えた段落だけ。残りは原文のまま）。
    """
    try:
        items = [ExportParagraph(**p) for p in json.loads(paragraphs)]
        if any(len(p.bbox) != 4 for p in items):
            raise ValueError("bbox は4つの数")
    except (ValueError, TypeError) as e:
        raise HTTPException(status_code=400, detail=f"paragraphs の形式が違います: {e}") from e
    try:
        data = pdf.render_translated(
            file.file.read(), [(p.page, tuple(p.bbox), p.translation) for p in items]
        )
    except Exception as e:  # 壊れたPDFなど
        raise HTTPException(status_code=400, detail=f"PDF を作れませんでした: {e}") from e
    return Response(content=data, media_type="application/pdf")


@app.post("/api/translate-batch", response_model=TranslateBatchResponse)
def translate_batch(req: TranslateBatchRequest) -> TranslateBatchResponse:
    texts = translate.translate_batch(req.texts, req.target_lang)
    return TranslateBatchResponse(translations=texts)


# 1段落ずつ（直前の段落を履歴に渡せる）。画面は使わなくなったが、評価・比較のために残す
@app.post("/api/translate-paragraph", response_model=TranslateParagraphResponse)
def translate_paragraph(req: TranslateParagraphRequest) -> TranslateParagraphResponse:
    text = translate.translate_paragraph(
        req.text,
        req.target_lang,
        history=[(h.source, h.translation) for h in req.history],
    )
    return TranslateParagraphResponse(translation=text)


# 要約・用語説明の Gemini キーは、画面で入力したものをヘッダー X-Gemini-Api-Key で受け取る
# （無ければサーバーの環境変数 GEMINI_API_KEY）。キーはログにも応答にも出さない
# Python 3.9 の FastAPI は `str | None` を解釈できないので Optional を使う
GeminiKeyHeader = Optional[str]  # noqa: UP045


@app.post("/api/summarize", response_model=SummarizeResponse)
def summarize_paper(
    req: SummarizeRequest, x_gemini_api_key: GeminiKeyHeader = Header(default=None)
) -> SummarizeResponse:
    summary = summarize.summarize_paper(req.paragraphs, req.target_lang, api_key=x_gemini_api_key)
    return SummarizeResponse(summary=summary)


@app.post("/api/explain", response_model=ExplainResponse)
def explain_term(
    req: ExplainRequest, x_gemini_api_key: GeminiKeyHeader = Header(default=None)
) -> ExplainResponse:
    res = explain.explain_term(req.term, req.target_lang, req.contexts, api_key=x_gemini_api_key)
    return ExplainResponse(term=req.term, **res)


def mount_frontend(target: FastAPI, dist: Path) -> bool:
    """ビルド済みの画面（frontend/dist）があれば "/" で配信する。API ルートより後に呼ぶこと。

    Colab から画面も一緒に配信すると、画面と API が同じ URL になり、API URL を手で入れなくてよい。
    dist が無ければ何もしない（手元の開発では Vite の dev サーバーで画面を出す）。
    """
    if not (dist / "index.html").is_file():
        return False
    target.mount("/", StaticFiles(directory=dist, html=True), name="frontend")
    return True


FRONTEND_DIST = Path(
    os.environ.get("FRONTEND_DIST", Path(__file__).resolve().parents[2] / "frontend" / "dist")
)
mount_frontend(app, FRONTEND_DIST)
