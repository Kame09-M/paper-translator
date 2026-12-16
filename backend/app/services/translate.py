"""文脈付きの段落翻訳。（担当: 寺田）

本番は PLaMo 3 Translate（Transformers の chat template を使う）。
モデルカード（https://huggingface.co/pfnet/plamo-3-translate-8b）で確認済みの使い方:
- target_lang / source_lang は言語コード（"ja", "en" など）
- context は文字列（周辺の文や状況の説明）
- 前の段落の原文と訳を user / assistant の履歴として渡すと、訳語や文体がそろう
- 入力全体＋出力で 32,768 トークン以内

アプリは直前の段落を渡さず、複数の段落をまとめて（バッチで）訳す（translate_batch）。
評価で直前の段落を渡しても訳は良くならず、まとめると数倍速いため（docs/DESIGN.md）。
"""

from __future__ import annotations

import os
import threading
from functools import lru_cache

from app.config import is_mock

MODEL_ID = os.environ.get("PLAMO_MODEL", "pfnet/plamo-3-translate-2b")
MAX_NEW_TOKENS = int(os.environ.get("MAX_NEW_TOKENS", "1024"))
HISTORY_PAIRS = 1  # 履歴として渡す直前の段落数

# GPU は1つなので、生成は1つずつ行う
# （画面の「続きを翻訳」などで要求が重なっても、同時に generate しない）
_generate_lock = threading.Lock()


def build_messages(text: str, history: list[tuple[str, str]]) -> list[dict[str, str]]:
    messages = []
    for src, tgt in history:
        messages.append({"role": "user", "content": src})
        messages.append({"role": "assistant", "content": tgt})
    messages.append({"role": "user", "content": text})
    return messages


def pass_cache_as_past_key_values(model) -> None:
    """transformers 5.24 以降でもキャッシュが PLaMo に届くようにする。

    5.24 から generate はキャッシュを `cache` という名前で prepare_inputs_for_generation に渡すが、
    PLaMo（modeling_plamo.py）は `past_key_values` で受け取る。そのままでは毎ステップで
    キャッシュが空になり、直前の1トークンしか見えずに最初の語を繰り返す。
    `cache` を `past_key_values` に渡し直す。
    5.23 以前は `cache` が来ないので何もしない。
    """
    original = model.prepare_inputs_for_generation

    def prepare(input_ids, past_key_values=None, **kwargs):
        cache = kwargs.pop("cache", None)
        if past_key_values is None:
            past_key_values = cache
        return original(input_ids, past_key_values=past_key_values, **kwargs)

    model.prepare_inputs_for_generation = prepare


@lru_cache(maxsize=1)
def _load():
    """モデルを1回だけ読み込む。GPU（Colab の CUDA か、Apple Silicon の Mac の MPS）で使う。"""
    import torch
    import transformers
    from transformers import AutoModelForCausalLM, AutoTokenizer

    print(f"transformers {transformers.__version__} / model {MODEL_ID}")  # 不具合の切り分け用

    tokenizer = AutoTokenizer.from_pretrained(MODEL_ID, trust_remote_code=True)
    if torch.cuda.is_available():
        # モデルカードは BF16 対応 GPU が前提。T4（BF16 非対応）は fp16 で動作を実測確認済み
        dtype = "bfloat16" if torch.cuda.is_bf16_supported() else "float16"
        model = AutoModelForCausalLM.from_pretrained(
            MODEL_ID, trust_remote_code=True, dtype=dtype, device_map="auto"
        )
    else:
        # Apple Silicon の Mac は MPS。fp16 と bf16 で訳も速さもほぼ同じ（docs/DESIGN.md）
        device = "mps" if torch.backends.mps.is_available() else "cpu"
        dtype = torch.float16 if device == "mps" else torch.float32
        model = AutoModelForCausalLM.from_pretrained(MODEL_ID, trust_remote_code=True, dtype=dtype)
        model.to(device)
    model.eval()
    print(f"device {model.device} / dtype {model.dtype}")
    pass_cache_as_past_key_values(model)
    return tokenizer, model


def _generate(
    messages: list[dict[str, str]],
    target_lang: str,
    context: str | None = None,
    max_new_tokens: int = MAX_NEW_TOKENS,
) -> str:
    # 読み込みも lock の中で行う（起動時の preload と二重に読み込まないため）
    with _generate_lock:
        tokenizer, model = _load()
        return _generate_locked(tokenizer, model, messages, target_lang, context, max_new_tokens)


def preload() -> None:
    """起動時にモデルを読み込んでおく（最初の段落を待たせないため）。MOCK では何もしない。"""
    if not is_mock():
        with _generate_lock:
            _load()


def _generate_locked(tokenizer, model, messages, target_lang, context, max_new_tokens) -> str:
    kwargs = {}
    if context:
        kwargs["context"] = context
    inputs = tokenizer.apply_chat_template(
        messages,
        source_lang="en",
        target_lang=target_lang,
        add_generation_prompt=True,
        return_dict=True,
        return_tensors="pt",
        **kwargs,
    ).to(model.device)
    output = model.generate(**inputs, do_sample=False, max_new_tokens=max_new_tokens)
    return tokenizer.decode(
        output[0, inputs["input_ids"].shape[1] :], skip_special_tokens=True
    ).strip()


def translate_batch(texts: list[str], target_lang: str) -> list[str]:
    """複数の段落をまとめて訳す（履歴なし）。1つずつ訳すのと同じ訳になる（docs/DESIGN.md）。"""
    if is_mock():
        return [f"[{target_lang}] {t}" for t in texts]
    if not texts:
        return []
    with _generate_lock:
        tokenizer, model = _load()
        return _generate_batch_locked(tokenizer, model, texts, target_lang)


def _generate_batch_locked(tokenizer, model, texts: list[str], target_lang: str) -> list[str]:
    import torch

    ids = [
        tokenizer.apply_chat_template(
            [{"role": "user", "content": t}],
            source_lang="en",
            target_lang=target_lang,
            add_generation_prompt=True,
            return_dict=True,
        )["input_ids"]
        for t in texts
    ]
    # 長さをそろえるため左に詰め物（pad）をし、attention_mask で無視させる
    # （tokenizer の padding_side も left）
    pad = tokenizer.pad_token_id
    width = max(len(i) for i in ids)
    input_ids = torch.tensor([[pad] * (width - len(i)) + i for i in ids], device=model.device)
    mask = torch.tensor([[0] * (width - len(i)) + [1] * len(i) for i in ids], device=model.device)
    output = model.generate(
        input_ids=input_ids,
        attention_mask=mask,
        do_sample=False,
        max_new_tokens=MAX_NEW_TOKENS,
        pad_token_id=pad,
    )
    return [tokenizer.decode(o[width:], skip_special_tokens=True).strip() for o in output]


def translate_text(text: str, target_lang: str, context: str | None = None) -> str:
    """履歴なしで短いテキストを訳す。context は解釈の参考にする文。"""
    if is_mock():
        return f"〈{text}〉"
    return _generate(
        [{"role": "user", "content": text}], target_lang, context=context, max_new_tokens=32
    )


def translate_paragraph(
    text: str,
    target_lang: str,
    history: list[tuple[str, str]] | None = None,
    context: str | None = None,
) -> str:
    if is_mock():
        return f"[{target_lang}] {text}"
    return _generate(build_messages(text, history or []), target_lang, context=context)


def translate_paragraphs(paragraphs: list[str], target_lang: str) -> list[str]:
    results: list[str] = []
    for i, p in enumerate(paragraphs):
        start = max(0, i - HISTORY_PAIRS)
        history = list(zip(paragraphs[start:i], results[start:i]))  # 直前の段落の原文と訳
        results.append(translate_paragraph(p, target_lang, history))
    return results
