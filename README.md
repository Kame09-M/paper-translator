# PaperNavi

要約と、論文の文脈に沿った用語説明で英語論文の読解を助けるアプリ（原文と訳文の対訳表示つき）
（Paper reading assistant with structured summarization, context-aware term explanation and side-by-side translation）

リポジトリ名は `paper-translator` のままです。

英語論文（PDF）を、元のレイアウトを保ったまま日本語などに翻訳し、論文全体の要約と、
読み手が選んだ語の「この論文での意味」の説明を付けて読解を助ける Web アプリです。
授業「Natural Language Processing with Deep Learning」（2026）の課題として作成しています。

> 開発中です。

## デモ動画・発表スライド

- デモ動画（編集版 mp4、約6.5MB）: [docs/presentation/paper_translator_demo_merged.mp4](docs/presentation/paper_translator_demo_merged.mp4)（[リリース](https://github.com/Kame09-M/paper-translator/releases/download/demo-2026-11-22/paper_translator_demo_merged.mp4)にも添付）
- デモ動画（スクリーンキャスト、約111MB）: [paper_translator_demo.webm](https://github.com/Kame09-M/paper-translator/releases/download/demo-2026-11-22/paper_translator_demo.webm)
- 発表スライド（日本語）: [docs/presentation/paper_translator_slides.pptx](docs/presentation/paper_translator_slides.pptx)
- 発表スライド（英語）: [docs/presentation/paper_translator_slides_en.pptx](docs/presentation/paper_translator_slides_en.pptx)

動画は GitHub の 100MB 制限を超えるため、[リリース](https://github.com/Kame09-M/paper-translator/releases/tag/demo-2026-11-22)に添付しています。

## Mac で動かす（本物の翻訳・おすすめ）

Apple Silicon の Mac なら、Colab を使わずに手元で本物の翻訳（PLaMo 3 Translate 2B）が動きます。
Python 3.10 以上と Node 20 以上が必要です（例: `brew install python@3.12 node`）。

```bash
./start-mac.sh
```

ブラウザで `http://localhost:8000` が開きます（止めるときは Ctrl+C）。初回だけ、Python の環境作り（約1GB）と
モデルのダウンロード（約6GB）で数分かかります。翻訳に API キーは要りません。
要約・用語説明を本物にするには、Gemini の API キーを画面右上の「接続設定」に入れます。

翻訳した論文（元の PDF・訳・要約・説明した語）は、この Mac のファイル
`~/Library/Application Support/PaperNavi/papernavi.sqlite3`（SQLite）に保存され、入力画面の「翻訳の履歴」から
見返せます。どのブラウザから開いても同じ履歴が見えます。「保存データを見る」で、保存している中身（件数・ファイルの大きさ・
論文ごとの訳の進み具合など）の確認、JSON での書き出し、削除ができます。バックアップはこのファイルをコピーするだけです
（Time Machine にも入ります）。Colab などで動かすときは、サーバーに保存せずブラウザ（IndexedDB）に保存します。

実測（M5 Pro / メモリ 48GB）: 論文1本（82段落）の翻訳が1分弱（Colab の T4 では十数分）。

## 動かし方（ローカル・MOCK）

GPU も API キーもなしで、ダミー翻訳で画面まで動きます。

```bash
# バックエンド（Python 3.9 以上）
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
MOCK=1 uvicorn app.main:app --reload --port 8000

# フロントエンド（別ターミナル、Node 20 以上）
cd frontend
npm install
npm run dev
```

ブラウザで表示された URL を開きます。API URL は自動で `http://localhost:8000` になります（変えるときは画面右上の「接続設定」）。

Mac 以外で本物の翻訳を動かすときは、Google Colab（GPU）を使います。`notebooks/colab_server.ipynb` を上から実行し、
最後に表示される「アプリを開く」のリンクを開けば使えます（画面も Colab から配信され、API URL は自動で入ります）。
Gemini の API キーは画面右上の「接続設定」に入れます（このブラウザにだけ保存されます）。

## テスト

```bash
cd backend && pytest && ruff check .
cd frontend && npm run build && npm run lint
```

## 処理の流れ

1. PDF をアップロードするか、論文の URL（arXiv の論文ページや PDF の URL）からサーバーが PDF を取得し、本文を抽出して段落に分ける
2. 段落を16個ずつまとめて翻訳し、原文ページの段落の位置に訳を重ねて表示する
3. 翻訳と並行して、論文全体を [研究背景]〜[結論] の6項目で要約する
4. 分からない語を選択すると、Wikipedia と論文検索（OpenAlex）で調べたうえで、一般的な意味とこの論文での使われ方を説明する（調べた資料へのリンクつき）

## 使用技術

- 翻訳: PLaMo 3 Translate（学習はしない。段落をまとめて訳す）
- 用語説明・要約: Gemini（google-genai）
- PDF の段落と位置の抽出: PyMuPDF（AGPL-3.0）
- PDF の表示: pdf.js（Apache-2.0）。原文ページと、段落の位置に訳を重ねたページを並べる
- フロントエンド: Vite + React + TypeScript
- バックエンド: FastAPI（推論は Google Colab の GPU 上で実行し、cloudflared で公開）

## 限界

- 図・表・数式・見出しは訳さず、原文ページのまま表示する
- 訳文は段落の枠に収まるよう文字を小さくするため、長い段落では読みにくくなることがある
- 用語説明と要約は LLM の出力のため、誤りを含む場合があります
