"""要約・用語説明が LLM に渡すプロンプトを、偽の llm.generate で確かめる（API キー不要）。"""

from __future__ import annotations

import pytest

from app.services import explain, llm, summarize


@pytest.fixture
def fake_llm(monkeypatch):
    calls = []

    def fake_generate(system: str, user: str, max_tokens: int, api_key: str | None = None) -> str:
        calls.append({"system": system, "user": user})
        return "生成結果"

    monkeypatch.setattr(llm, "generate", fake_generate)
    monkeypatch.setenv("MOCK", "0")
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    return calls


def test_summarize_sends_whole_paper_once_with_format(fake_llm):
    out = summarize.summarize_paper(["First paragraph.", "Second paragraph."], "ja")
    assert out == "生成結果"
    assert len(fake_llm) == 1  # 論文全体を1回で渡す
    prompt = fake_llm[0]["system"] + fake_llm[0]["user"]
    for heading in ["[研究背景]", "[研究目的]", "[方法]", "[結果]", "[考察]", "[結論]"]:
        assert heading in prompt
    assert "300字以内" in prompt
    assert "First paragraph." in fake_llm[0]["user"]
    assert "Second paragraph." in fake_llm[0]["user"]


def test_explain_uses_term_and_contexts(fake_llm):
    out = explain.explain_term("attention", "ja", ["Self-attention relates positions."])
    assert out == {"explanation": "生成結果", "sources": []}
    assert len(fake_llm) == 2  # 検索語づくり + 説明
    user = fake_llm[1]["user"]
    assert "attention" in user
    assert "Self-attention relates positions." in user


def test_mock_summary_has_all_headings(monkeypatch):
    monkeypatch.setenv("MOCK", "1")
    out = summarize.summarize_paper(["A paragraph."], "ja")
    for heading in ["[研究背景]", "[研究目的]", "[方法]", "[結果]", "[考察]", "[結論]"]:
        assert heading in out


def test_key_from_request_enables_llm_even_without_env(monkeypatch):
    calls = []

    def fake_generate(system, user, max_tokens, api_key=None):
        calls.append(api_key)
        return "本物"

    monkeypatch.setattr(llm, "generate", fake_generate)
    monkeypatch.setenv("MOCK", "0")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    # キーが無ければダミー、画面から渡されたキーがあれば本物を呼ぶ
    assert "ダミー" in summarize.summarize_paper(["A paragraph."], "ja")
    assert summarize.summarize_paper(["A paragraph."], "ja", api_key="from-ui") == "本物"
    assert explain.explain_term("x", "ja", ["ctx"], api_key="from-ui")["explanation"] == "本物"
    assert calls == ["from-ui", "from-ui", "from-ui"]  # 要約1回 + 説明2回


def test_explain_researches_and_numbers_sources(monkeypatch):
    from app.services import research

    answers = iter(
        ["Hawkes process model\nHawkes process", "一般的な説明です [3][1]。\n\n論文では… [2, 3]"]
    )
    calls = []

    def fake_generate(system, user, max_tokens, api_key=None):
        calls.append(user)
        return next(answers)

    monkeypatch.setattr(llm, "generate", fake_generate)
    monkeypatch.setenv("MOCK", "0")
    monkeypatch.setenv("GEMINI_API_KEY", "k")
    searched = []
    found = [
        {"kind": "wikipedia", "title": f"S{i}", "url": f"https://s/{i}", "text": f"T{i}"}
        for i in range(1, 5)
    ]
    monkeypatch.setattr(research, "search", lambda *qs: searched.append(qs) or found)
    out = explain.explain_term("ホークス過程モデル", "ja", ["We fit a Hawkes process model."])
    assert "ホークス過程モデル" in calls[0] and "We fit a Hawkes process model." in calls[0]
    assert searched == [("Hawkes process model", "Hawkes process")]
    assert "[1] S1" in calls[1] and "[4] S4" in calls[1] and "We fit" in calls[1]
    # 引用された資料（3, 1, 2）だけを、出てきた順に番号を振り直す。S4 は引用されていないので外す
    assert out["explanation"] == "一般的な説明です [1][2]。\n\n論文では… [3, 1]"
    assert [s["title"] for s in out["sources"]] == ["S3", "S1", "S2"]
    assert set(out["sources"][0]) == {"kind", "title", "url"}


def test_explain_works_when_research_fails(fake_llm):
    # conftest で通信できないようにしてある: 資料なしで説明する
    out = explain.explain_term("attention", "ja", ["ctx"])
    assert out["sources"] == []
    assert "見つからなかった" in fake_llm[-1]["user"]
