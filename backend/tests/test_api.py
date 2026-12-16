from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health():
    res = client.get("/api/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok", "mock": True}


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
        explain, "explain_term", lambda t, lang, ctx, api_key=None: seen.setdefault("e", api_key)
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
