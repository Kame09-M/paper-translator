# 設計書

迷ったらまずここを読む。決めたことが変わったら、ここも直す。

## 処理の流れ

```
PDF ──pdf.py──▶ 段落リスト（ページ番号・位置つき）
               ├─translate.py（16段落ずつまとめて訳す。直前の段落も用語集も渡さない）──▶ 段落ごとの訳
               └─summarize.py（論文全体を1回で Gemini に渡す）──▶ [研究背景]〜[結論] の要約

語を選択 →「この用語のこの論文での意味を説明」──explain.py（Wikipedia・OpenAlex で調べた資料＋選んだ位置の段落＋その語を含む段落）──▶ 説明と資料のリンク
```

- 2026-11-21 方針変更: 自動の用語集（頻度で用語を選び訳語を固定）は選ぶ語のセンスが悪かったのでやめた。
  訳は素直に訳し、分からない語は読み手が選んで説明させる
- `MOCK=1`: 翻訳・説明・要約がすべてダミー。PDF 抽出は MOCK でも本物が動く
- `MOCK=0`: 翻訳が PLaMo 3 Translate になる（GPU 必須。Colab の CUDA か、Apple Silicon の Mac の MPS）。説明・要約は `GEMINI_API_KEY` があるときだけ本物（`config.use_llm_mock()`）

## 要約の形式（summarize.py のプロンプト）

```
[研究背景] [研究目的] [方法] [結果] [考察] [結論]
- 各項目を箇条書きにして300字以内で出力する
```

## Gemini の使い方（google-genai。PyPI の README・AI Studio のドキュメントで 2026-11 確認）

- `genai.Client()` は環境変数 `GEMINI_API_KEY` を読む。呼び出しは `client.models.generate_content`（`llm.py`）
  （新しい interactions API もあるが、Python 3.9 で入る 1.47 には無いので両方にある generate_content を使う）
- モデルは環境変数 `GEMINI_MODEL`（既定 `gemini-3.5-flash-lite`。Stable）。`gemini-2.5-flash` と `gemini-2.5-pro` は廃止予定で、
  2026-12-01 からそれぞれ `gemini-3.5-flash-lite`、`gemini-3.8-flash` に自動で振り替えられる（`gemini-2.5-flash-lite` は廃止予定なし）

## Gemini の無料枠（公式ドキュメントの pricing・rate-limits・models で 2026-11-22 確認）

- `gemini-3.5-flash-lite` は**無料枠で使える**（入力・出力とも Free of charge）。有料枠は 1M トークンあたり入力 $0.30、出力 $2.50
- **無料枠では、送った内容が Google の製品改善に使われる**（Used to improve our products: 無料 Yes / 有料 No）。
  公開済みの論文なら問題になりにくいが、未発表の原稿を入れるときは注意
- 回数の上限（RPM・TPM・RPD）の**具体的な数字は公式ドキュメントに載っていない**。
  「usage tier などで変わり、Google AI Studio で確認できる」とある。自分のプロジェクトの値は AI Studio の rate limit の画面で見る
- 上限は **API キーごとではなくプロジェクトごと**。1日の上限（RPD）は太平洋時間の午前0時（日本時間の17時、夏時間は16時）にリセット
- 上限を超えると rate limit のエラーになる（公式にはコードの記載なし）。今の `llm.py` は再試行しないので、画面に「要約を取得できませんでした」と出る
- このアプリの呼び出し回数: 要約は論文1本で**1回**（全段落を1回で渡す）、用語説明は語を選ぶたびに**2回**（検索語づくりと説明）。
  1日に数本の論文を読む程度なら回数の上限には届きにくい見込み。ただし要約は論文全体（1〜2万トークン程度）を1回で送るので、
  1分あたりのトークン数（TPM）の上限が小さいと引っかかる可能性がある（実測していない）

## PLaMo 3 Translate の使い方（モデルカードで確認済み）

- `apply_chat_template(messages, source_lang="en", target_lang="ja", context=...)`
- 言語は言語コード（`ja`, `en`, `zh-hans` など全53言語。モデルカードの Supported Languages）
- `glossary` 引数（用語集）もあるが、今は使わない（上の方針変更）
- 前の段落を「履歴」として渡せる（`user`=原文, `assistant`=訳）。モデルカードでは訳語・文体がそろうとあるが、
  評価で効果がなかったので画面は渡さない（下の「直前の段落を渡すのをやめた理由」）
- `context`: 文字列。今は未使用（論文タイトルなどを入れる余地あり）
- 入力全体＋出力で 32,768 トークン以内
- モデルは環境変数 `PLAMO_MODEL`（既定 `pfnet/plamo-3-translate-2b`）
- ライセンス: PLaMo Community License（学術・非商用は無料、登録不要）

## 配信（Colab）

- Colab で画面をビルドし（`npm run build`、Node は `nodejs-wheel`）、FastAPI が `frontend/dist` を `/` で配信する（`main.mount_frontend`）
- 画面と API が同じ URL になるので、ビルドした画面の API URL の既定値は `window.location.origin`。手元の dev サーバーでは `http://localhost:8000`
- Gemini のキーは画面で入力し、ヘッダー `X-Gemini-Api-Key` で要約・説明のときだけ送る（無ければ環境変数 `GEMINI_API_KEY`）

## API

型の正本は `backend/app/schemas.py` と `frontend/src/types.ts`。必ず同時に直す。

翻訳は**16段落ずつ**まとめて呼ぶ（`/api/translate-batch`）。論文1本を1回で訳すと時間がかかり、cloudflared の
接続が切れる（約100秒）ため、1回を短くし、訳せた段落から画面に出す。まとめて生成すると GPU を効率よく使え、
1段落ずつより数倍速い（下の実測）。

| メソッド | パス | 入力 | 出力 | 時間の目安 |
|---|---|---|---|---|
| GET | `/api/health` | なし | `{status, mock}` | |
| GET | `/api/fetch-pdf?url=…` | クエリ: `url`（arXiv の論文ページか PDF の URL） | PDF の中身（`application/pdf`、ファイル名はヘッダー `X-Filename`） | 数秒 |
| POST | `/api/prepare` | multipart: `file`（PDF）, `target_lang`（言語コード、既定 `ja`） | `{target_lang, pages[], paragraphs[]}` | 数秒 |
| POST | `/api/translate-batch` | JSON: `{texts[], target_lang}`（最大32段落） | `{translations[]}`（同じ順） | Mac で16段落あたり約10秒 |
| POST | `/api/translate-paragraph` | JSON: `{text, target_lang, history[]}` | `{translation}` | 画面は使わない（比較用に残す） |
| POST | `/api/summarize` | JSON: `{target_lang, paragraphs[]}`（原文） | `{summary}`（6項目のテキスト） | LLM API 次第 |
| POST | `/api/explain` | JSON: `{term, target_lang, contexts[]}` | `{term, explanation, sources[]}`（`sources`: `{kind, title, url}`。説明の中の `[n]` は n 番目） | 数秒（検索＋LLM API） |
| GET | `/api/library` | なし | `{papers[], path, bytes}`（一覧。訳の本文は含めない） | 一瞬 |
| POST | `/api/library` | multipart: `file`（PDF）, `name`, `url`, `doc`（prepare の結果の JSON 文字列） | 保存した1件 | 一瞬 |
| GET | `/api/library/{id}`, `/api/library/{id}/pdf` | なし | 保存した1件 / PDF | 一瞬 |
| PUT | `/api/library/{id}` | JSON: `{translations[], summary, terms[]}` | 204 | 一瞬 |
| DELETE | `/api/library/{id}`, `/api/library` | なし | 204 / `{deleted}` | 一瞬 |
| POST | `/api/export-pdf` | multipart: `file`（元の PDF）, `paragraphs`（`[{page, bbox, translation}]` の JSON 文字列） | 訳文を入れた PDF（`application/pdf`） | 数秒 |

- `fetch-pdf`: URL から読むときに使う。ブラウザからは CORS で多くの論文サイトの PDF を直接取れない
  （2026-11-22 に調べた範囲では arXiv だけが許可）ので、サーバーが代わりに取り、画面はそれを `/api/prepare` に渡す。
  arXiv の `/abs/…` は `/pdf/…` に直す。Colab のサーバーは公開 URL で誰でも呼べるので、http/https 以外・
  社内やローカルのアドレス（リダイレクト先も）・PDF 以外・50 MB 超は断る（`services/fetch.py`）。
  OpenReview（403）や PubMed Central（確認ページが返る）、購読が必要な出版社からは取れない
- `pages[]`（prepare の出力）: `{width, height}`（pt）。全ページ分
- `paragraphs[]`（prepare の出力）: `{id, source, page, bbox}`。`bbox` は `[x0, y0, x1, y1]`（pt、ページ左上が原点）
- 段落は PyMuPDF のテキストブロック。訳すのは文章のブロックだけ（見出し・表・数式・著者欄・References 以降は含めない）
- 画面は元の PDF を pdf.js で描き、段落の位置に訳を重ねる（図・表・数式は原文ページのまま残る）
- `export-pdf`: 「訳文PDFをダウンロード」で使う。サーバーは PDF も訳も覚えていないので、画面が元の PDF と
  訳し終えた段落を送る。段落の位置の原文の文字を消し、同じ枠に訳文を入れる（枠に入らなければ文字を小さくする。
  `services/pdf.py` の `render_translated`）。未翻訳の段落と図・表・数式・見出しは原文のまま
- 翻訳の履歴（元の PDF・段落・訳・要約・説明した語）の保存先は2つ（`frontend/src/history.ts` の `PaperStore`）:
  - **サーバーの SQLite**（`services/library.py`、`/api/library`）: 手元の Mac で `start-mac.sh` から起動したとき
    （`PAPERNAVI_LIBRARY=1`。`/api/health` の `library` が true）。ファイルは
    `~/Library/Application Support/PaperNavi/papernavi.sqlite3`（`PAPERNAVI_DATA_DIR` で変えられる）。
    どのブラウザからも同じ履歴が見え、ブラウザのデータ削除や容量不足で消えない。このとき CORS は localhost の画面
    だけに絞る（全オリジンを許すと、ブラウザで開いた別のサイトから保存した論文を読まれ、消されうる）
  - **ブラウザの IndexedDB**: それ以外（Colab など）。Colab のサーバーは止めると中身が消え、URL が公開されているため
- 訳・要約・説明した語が増えるたびに保存し（サーバーへは順番に送る）、入力画面の一覧から開ける。途中で止まった翻訳は
  「続きを翻訳」で残りだけ訳す。履歴の「保存データを見る」で中身を一覧できる（`frontend/src/StorageView.tsx`。
  件数・ファイルの大きさと場所（SQLite）／使用量と上限（IndexedDB）・論文ごとの PDF と訳の大きさ・
  1件ずつの JSON 書き出し（PDF は含まない）・削除・すべて削除）
- `history[]`（translate-paragraph の入力）: `{source, translation}`。直前の段落の原文と訳
- 画面の流れ: prepare → summarize を並行で開始 → translate-batch に16段落ずつ順に送る
- 語の選択: 原文は pdf.js のテキスト層、訳は重ねた訳文で選べる。選ぶとボタンが出る
- `contexts[]`（explain の入力）: 画面が集める。選んだ位置の段落を先頭に、その語を原文か訳に含む段落を最大3つ。
  訳があれば「原文: … / 訳: …」の形（`frontend/src/selection.ts` の `buildContexts`）

## 用語説明のリサーチ（`services/research.py`, `services/explain.py`）

以前は段落だけを根拠にしていたため、タイトルにしか出てこない語などは「段落からは分からない」としか言えなかった。
そこで、無料・キーなしの公開資料で調べてから説明させる。

1. Gemini に検索語を2つ作らせる: 論文での英語の言い方（例: Bayesian mixture Hawkes model）と、
   Wikipedia で引く一般的な概念名（例: Hawkes process）。選んだ語が訳文（日本語）でも英語で調べられる
2. 英語版 Wikipedia（検索 → 上位ページの要約）と OpenAlex（論文のタイトルと要旨）を並行して調べる（1〜2秒）。
   Wikipedia は全文検索なので、タイトルが検索語と1語も重ならないページは捨てる（長い語だと「量子力学」などが来た）
3. 資料・Gemini の知識・段落をもとに「一般的な意味」と「この論文での使われ方」を書かせる。
   資料を根拠にした文には `[1]` などを付けさせ、引用された資料だけを番号を振り直して画面に出す（リンクつき）

- 外に送るのは検索語だけで、論文の本文は送らない。失敗・時間切れ（8秒）の資料は使わずに説明する
- Gemini の検索機能（Grounding with Google Search）は使わない: `gemini-3.5-flash-lite` の無料枠では使えない
  （有料枠で月 5,000 回まで無料、その後 1,000 回あたり $14。公式の料金ページ、2026-12 確認）
- arXiv と Semantic Scholar の API は、キーなしだと 429（回数制限）で断られることが多かったので使わない
- OpenAlex はキーなしだと1日の上限がある（応答ヘッダー `x-ratelimit-remaining`。検索1回で 10 減り、試したときの残りは 990）。
  上限に達すると論文の資料が無くなるだけで、説明は出る

## 担当の境界

| ファイル | 担当 | 本番で差し替える関数 |
|---|---|---|
| `services/pdf.py` | 寺田 | `extract_layout`（段落の位置・訳す範囲の判定） |
| `services/translate.py` | 寺田 | `translate_paragraph`（PLaMo 3 Translate） |
| `services/explain.py` | 市川 | `explain_term`（LLM API） |
| `services/summarize.py` | 市川 | `summarize_paper`（LLM API） |
| `services/llm.py` | 市川 | `generate`（Gemini 呼び出し） |
| `services/fetch.py` | 市川 | `fetch_pdf`（URL から PDF を取る） |
| `frontend/` | 市川 | 全部 |

関数のシグネチャを変えずに中身だけ差し替えれば、相手の作業に影響しない。

## 未確認事項（推測で書かない）

- Gemini 無料枠の具体的な上限（RPM・TPM・RPD）。公式ドキュメントに数字がなく、AI Studio でプロジェクトごとに確認する

## transformers のバージョン（2026-11-22）

- `transformers==5.23.0` に固定（`requirements-gpu.txt`）。モデルカードに指定はない
- 5.24.0 では訳が最初の語の繰り返しになる（例: `TransformerTransformer…`、`こんにちは。こんにちは。…`）。
  5.24 から `generate` がキャッシュを `cache` という名前で渡すが、PLaMo の `prepare_inputs_for_generation`
  は `past_key_values` で受け取るため、毎ステップでキャッシュが空になり、直前の1トークンしか見えない
- 上げるときは、PLaMo 側（`modeling_plamo.py`）が `cache` に対応したことを確かめてから

## 実測（2026-11-21, Colab T4, plamo-3-translate-2b, fp16）

- T4 の fp16 で動作し、訳は自然な日本語になる（モデルカードでは未保証だが実測で確認）
- 1段落あたり約 10.5 秒 → 論文1本（約100段落）で約 17 分。用語集 20 語の訳語決定は約 5 秒
- 用語集は効く（attention → 注意機構 が全段落でそろう）。ただし用語単体訳の質が悪いと訳を悪くする
  （recurrent → 反復的な、positions → ポジション）。一般語（input, output, different など）も用語に混ざる

## 実測（2026-12-16, Mac M5 Pro 48GB, MPS, plamo-3-translate-2b）

- `./start-mac.sh` で起動（`backend/requirements-mac.txt`、Python 3.12、torch 2.15.0、transformers 5.23.0）。
  モデル定義（`modeling_plamo.py`）は素の PyTorch だけで CUDA 専用の処理がなく、MPS でそのまま動く
- 論文1本（1706.03762、82段落）を画面から翻訳して約 145 秒（1段落あたり平均約 1.8 秒、生成は約 40 トークン/秒）
- fp16 と bf16 で訳はほぼ同じ（5段落中1か所の語の違いだけ）、速さも同じ（約 2.3 秒/段落）なので fp16 にした
- 訳は Colab（T4, fp16）と同じ傾向の自然な日本語（例: 「第31回ニューラル情報処理システム会議（NIPS 2017）、
  米国カリフォルニア州ロングビーチ。」）
- 上は直前の段落を履歴に渡し、1段落ずつ訳していたときの数字

## まとめて訳す（バッチ）（2026-12-16, 同じ Mac）

- 長さをそろえるため左に pad を詰め、attention_mask で無視させる（tokenizer の `padding_side` も `left`）。
  `modeling_plamo.py` の位置は pad を数えずに振られないが、RoPE は相対位置なので影響しない見込みで、実際に
  32段落を1つずつ訳したものと比べて、8・16段落ずつでは32段落とも同じ訳、4段落ずつでは31段落が同じだった
  （fp16 の計算順の違いで1段落だけ変わった）
- 履歴なしで 32 段落: 1つずつ 3.08 秒/段落、4つずつ 1.66、8つずつ 1.15、16つずつ 0.91
- 画面から論文1本（82段落）: 8段落ずつで約 83 秒、16段落ずつで約 50 秒以内（1つずつ・履歴ありは約 145 秒）。
  16 にした。1回の待ちが長くなるので、最初の訳が出るまで約 10 秒かかる

## 直前の段落を渡すのをやめた理由（2026-12-16）

評価ノートブック（ブランチ `feat/eval-translation` の `notebooks/eval_translation.ipynb`、Mac の MPS）の結果:

- FLORES-200 英→日 204 文: 履歴なし BLEU 36.5 / chrF 44.5、履歴あり BLEU 36.4 / chrF 44.2。
  履歴ありが良かった割合はブートストラップで BLEU 0.39 / chrF 0.21 で、良くなったとは言えない
- 論文（1706.03762 の 20 段落）で訳語のそろい方は、履歴ありの方がむしろばらついた
  （self-attention: なし 83% / あり 33%、attention: なし 100% / あり 70%。encoder・decoder はどちらも 100%）
- 件数が少なく自動指標だけの簡易評価なので、「効果は見られなかった」まで。渡さないとまとめて訳せて数倍速いので、渡さない

## 評価

簡易でよい。文脈（直前の段落）あり／なしの比較は済んだ（上の「直前の段落を渡すのをやめた理由」）。ほかの観点は要相談（例: 
要約が6項目・各300字以内に収まるか、選んだ語の説明がその論文での意味になっているかを数語で目視）。

## 対象外

図・表・数式・見出しの翻訳（原文ページのまま表示する）。
