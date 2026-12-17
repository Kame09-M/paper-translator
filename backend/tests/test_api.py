from __future__ import annotations

import json

from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health():
    res = client.get("/api/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok", "mock": True, "library": False}


def test_prepare_returns_paragraphs_with_layout(sample_pdf):
    res = client.post(
        "/api/prepare",
        files={"file": ("sample.pdf", sample_pdf, "application/pdf")},
        data={"target_lang": "ja"},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["target_lang"] == "ja"
    assert len(body["paragraphs"]) == 1
    assert body["paragraphs"][0]["id"] == 0
    assert body["paragraphs"][0]["page"] == 0
    assert len(body["paragraphs"][0]["bbox"]) == 4
    assert body["pages"] == [{"width": 612, "height": 792}]
    assert "glossary" not in body


def test_prepare_rejects_non_pdf():
    res = client.post(
        "/api/prepare",
        files={"file": ("x.pdf", b"not a pdf", "application/pdf")},
    )
    assert res.status_code == 400


def test_translate_paragraph_with_history():
    res = client.post(
        "/api/translate-paragraph",
        json={
            "text": "Attention layers stack attention.",
            "target_lang": "ja",
            "history": [{"source": "Prev.", "translation": "前。"}],
        },
    )
    assert res.status_code == 200, res.text
    assert res.json()["translation"] == "[ja] Attention layers stack attention."


def test_translate_paragraph_history_is_optional():
    res = client.post(
        "/api/translate-paragraph",
        json={"text": "Hello world.", "target_lang": "ja"},
    )
    assert res.status_code == 200, res.text


def test_translate_batch_keeps_order():
    texts = ["First.", "Second paragraph.", "Third."]
    res = client.post("/api/translate-batch", json={"texts": texts, "target_lang": "ja"})
    assert res.status_code == 200, res.text
    assert res.json()["translations"] == [f"[ja] {t}" for t in texts]


def test_translate_batch_rejects_empty_and_too_many():
    empty = {"texts": [], "target_lang": "ja"}
    assert client.post("/api/translate-batch", json=empty).status_code == 422
    many = {"texts": ["a"] * 33, "target_lang": "ja"}
    assert client.post("/api/translate-batch", json=many).status_code == 422


def test_summarize():
    res = client.post(
        "/api/summarize",
        json={"target_lang": "ja", "paragraphs": ["First paragraph here.", "Second one."]},
    )
    assert res.status_code == 200
    summary = res.json()["summary"]
    for heading in ["[研究背景]", "[研究目的]", "[方法]", "[結果]", "[考察]", "[結論]"]:
        assert heading in summary


def test_explain():
    res = client.post(
        "/api/explain",
        json={"term": "attention", "target_lang": "ja", "contexts": ["a", "b"]},
    )
    assert res.status_code == 200
    assert res.json()["term"] == "attention"


def test_gemini_key_header_is_passed_to_services(monkeypatch):
    from app.services import explain, summarize

    seen = {}
    monkeypatch.setattr(
        summarize, "summarize_paper", lambda ps, lang, api_key=None: seen.setdefault("s", api_key)
    )
    monkeypatch.setattr(
        explain,
        "explain_term",
        lambda t, lang, ctx, api_key=None: {"explanation": seen.setdefault("e", api_key)},
    )
    headers = {"X-Gemini-Api-Key": "key-from-ui"}
    client.post("/api/summarize", json={"target_lang": "ja", "paragraphs": ["a"]}, headers=headers)
    client.post(
        "/api/explain", json={"term": "t", "target_lang": "ja", "contexts": []}, headers=headers
    )
    assert seen == {"s": "key-from-ui", "e": "key-from-ui"}


def test_mount_frontend_serves_index_and_keeps_api(tmp_path):
    from fastapi import FastAPI

    from app.main import health, mount_frontend

    (tmp_path / "index.html").write_text("<p>app</p>")
    test_app = FastAPI()
    test_app.get("/api/health")(health)
    assert mount_frontend(test_app, tmp_path) is True
    c = TestClient(test_app)
    assert c.get("/").text == "<p>app</p>"
    assert c.get("/api/health").json()["status"] == "ok"


def test_mount_frontend_skips_missing_dist(tmp_path):
    from fastapi import FastAPI

    from app.main import mount_frontend

    assert mount_frontend(FastAPI(), tmp_path / "no-such-dir") is False


def test_export_pdf_replaces_paragraph_with_translation(sample_pdf):
    import json

    import fitz

    files = {"file": ("sample.pdf", sample_pdf, "application/pdf")}
    para = client.post("/api/prepare", files=files).json()["paragraphs"][0]
    res = client.post(
        "/api/export-pdf",
        files=files,
        data={
            "paragraphs": json.dumps(
                [{"page": para["page"], "bbox": para["bbox"], "translation": "注意機構を<使う>。"}]
            )
        },
    )
    assert res.status_code == 200, res.text
    assert res.headers["content-type"] == "application/pdf"
    text = fitz.open(stream=res.content, filetype="pdf")[0].get_text()
    assert "注意機構を<使う>。" in text
    assert "Transformer" not in text  # 原文は消えている
    assert len(res.content) < 1_000_000  # フォントは使った文字だけ


def test_export_pdf_rejects_bad_paragraphs(sample_pdf):
    files = {"file": ("sample.pdf", sample_pdf, "application/pdf")}
    assert client.post("/api/export-pdf", files=files, data={"paragraphs": "x"}).status_code == 400
    bad = '[{"page": 0, "bbox": [1, 2], "translation": "a"}]'
    assert client.post("/api/export-pdf", files=files, data={"paragraphs": bad}).status_code == 400


# ---------- 翻訳した論文の保存（SQLite） ----------


def _library_client(monkeypatch, tmp_path):
    monkeypatch.setenv("PAPERNAVI_LIBRARY", "1")
    monkeypatch.setenv("PAPERNAVI_DATA_DIR", str(tmp_path))
    return client


def test_library_is_off_by_default(monkeypatch):
    monkeypatch.delenv("PAPERNAVI_LIBRARY", raising=False)
    assert client.get("/api/health").json()["library"] is False
    assert client.get("/api/library").status_code == 404


def test_library_add_update_get_delete(monkeypatch, tmp_path, sample_pdf):
    c = _library_client(monkeypatch, tmp_path)
    assert c.get("/api/health").json()["library"] is True
    files = {"file": ("sample.pdf", sample_pdf, "application/pdf")}
    doc = c.post("/api/prepare", files=files).json()

    res = c.post(
        "/api/library",
        files=files,
        data={"name": "sample.pdf", "url": "https://arxiv.org/abs/1", "doc": json.dumps(doc)},
    )
    assert res.status_code == 200, res.text
    paper = res.json()
    assert paper["translations"] == [None]
    assert paper["doc"] == doc
    pid = paper["id"]

    source = {"kind": "wikipedia", "title": "Attention", "url": "https://w/A"}
    term = {
        "term": "attention",
        "status": "done",
        "explanation": "注意。",
        "contexts": ["c"],
        "sources": [source],
    }
    body = {"translations": ["訳。"], "summary": "要約", "terms": [term]}
    assert c.put(f"/api/library/{pid}", json=body).status_code == 204

    got = c.get(f"/api/library/{pid}").json()
    assert got["translations"] == ["訳。"]
    assert got["summary"] == "要約"
    assert got["terms"] == [term]
    assert c.get(f"/api/library/{pid}/pdf").content == sample_pdf

    listing = c.get("/api/library").json()
    assert listing["path"].startswith(str(tmp_path))
    assert listing["bytes"] > 0
    [summary] = listing["papers"]
    assert summary["translated"] == 1 and summary["paragraphs"] == 1
    assert summary["has_summary"] is True
    assert summary["terms"] == ["attention"]
    assert summary["pdf_bytes"] == len(sample_pdf)

    assert c.delete(f"/api/library/{pid}").status_code == 204
    assert c.get(f"/api/library/{pid}").status_code == 404
    assert c.get("/api/library").json()["papers"] == []


def test_library_delete_all(monkeypatch, tmp_path, sample_pdf):
    c = _library_client(monkeypatch, tmp_path)
    files = {"file": ("sample.pdf", sample_pdf, "application/pdf")}
    doc = json.dumps(c.post("/api/prepare", files=files).json())
    for _ in range(2):
        c.post("/api/library", files=files, data={"name": "s.pdf", "doc": doc})
    assert c.delete("/api/library").json() == {"deleted": 2}
    assert c.get("/api/library").json()["papers"] == []


def test_library_rejects_bad_input(monkeypatch, tmp_path, sample_pdf):
    c = _library_client(monkeypatch, tmp_path)
    files = {"file": ("sample.pdf", sample_pdf, "application/pdf")}
    bad = c.post("/api/library", files=files, data={"name": "s.pdf", "doc": "{}"})
    assert bad.status_code == 400
    assert c.get("/api/library/..%2F..%2Fetc").status_code == 404
    missing = {"translations": [], "summary": "", "terms": []}
    assert c.put("/api/library/" + "0" * 32, json=missing).status_code == 404
