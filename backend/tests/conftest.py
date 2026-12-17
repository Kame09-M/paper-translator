from __future__ import annotations

import os

import pytest

os.environ.setdefault("MOCK", "1")


def make_pdf(text: str) -> bytes:
    """テキスト1行だけの最小PDFを作る（テスト用）。"""
    stream = f"BT /F1 10 Tf 20 700 Td ({text}) Tj ET".encode("latin-1")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
        b"/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = b"%PDF-1.4\n"
    offsets = []
    for i, obj in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + obj + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    for off in offsets:
        out += b"%010d 00000 n \n" % off
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (
        len(objects) + 1,
        xref,
    )
    return out


@pytest.fixture
def sample_pdf() -> bytes:
    return make_pdf(
        "Transformer models use attention. The attention mechanism lets the "
        "transformer weigh tokens, and attention is computed in parallel."
    )


@pytest.fixture(autouse=True)
def no_research_network(monkeypatch):
    """テストでは用語説明のリサーチ（Wikipedia・OpenAlex）に通信しない。資料は見つからない扱い"""
    from app.services import research

    def offline(url):
        raise OSError("tests do not use the network")

    monkeypatch.setattr(research, "_get_json", offline)
