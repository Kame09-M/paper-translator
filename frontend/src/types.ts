// API の型。変更するときは backend/app/schemas.py も必ず同時に直す。

export interface SourceParagraph {
  id: number
  source: string
  page: number // 0 始まりのページ番号
  bbox: [number, number, number, number] // 段落の位置 [x0, y0, x1, y1]。単位は pt、ページの左上が原点
}

export interface PageSize {
  width: number // pt
  height: number
}

export interface PrepareResponse {
  target_lang: string
  pages: PageSize[] // 全ページ（訳す段落がないページも含む）
  paragraphs: SourceParagraph[]
}

/** 訳文 PDF に入れる1段落（/api/export-pdf の paragraphs の要素） */
export interface ExportParagraph {
  page: number // 0 始まりのページ番号
  bbox: [number, number, number, number] // prepare が返した段落の位置
  translation: string
}

export interface HistoryPair {
  source: string
  translation: string
}

export interface TranslateBatchRequest {
  texts: string[] // 原文の段落（最大32。画面は16個ずつ送る）
  target_lang: string
}

export interface TranslateBatchResponse {
  translations: string[] // texts と同じ順
}

export interface TranslateParagraphRequest {
  text: string
  target_lang: string
  history?: HistoryPair[] // 直前の段落の原文と訳（訳語・文体をそろえるため）
}

export interface TranslateParagraphResponse {
  translation: string
}

export interface SummarizeRequest {
  target_lang: string
  paragraphs: string[] // 原文の段落
}

export interface SummarizeResponse {
  summary: string // [研究背景]〜[結論] の6項目。各項目は「- 」の箇条書き
}

export interface ExplainRequest {
  term: string
  target_lang: string
  contexts: string[] // 選んだ語が出てくる段落（原文。訳があれば添える）
}

/** 説明のために調べた資料（説明の中の [n] は sources の n 番目） */
export interface ExplainSource {
  kind: string // 'wikipedia' か 'paper'（OpenAlex で見つけた論文）
  title: string
  url: string
}

export interface ExplainResponse {
  term: string
  explanation: string
  sources: ExplainSource[]
}

export interface HealthResponse {
  status: string
  mock: boolean
  library: boolean // 翻訳した論文をサーバー（SQLite）に保存するか。false なら画面がブラウザに保存する
}

// ---------- 翻訳した論文の保存（/api/library。手元の Mac で動かすときだけ） ----------

export interface TermRecord {
  term: string
  status: string
  explanation: string
  contexts: string[]
  sources?: ExplainSource[] // 調べた資料（リサーチ機能より前に保存した語には無い）
}

export interface LibraryPaper {
  id: string
  name: string // 元の PDF のファイル名
  url: string // URL から読み込んだときの元のページ（アップロードなら空）
  created_at: number // ms
  updated_at: number
  doc: PrepareResponse
  translations: (string | null)[] // 段落の id 順。未翻訳は null
  summary: string // 取得できていなければ空
  terms: TermRecord[]
}

export interface LibraryUpdateRequest {
  translations: (string | null)[]
  summary: string
  terms: TermRecord[]
}

/** 一覧用の1件（訳の本文は含めない） */
export interface LibraryPaperSummary {
  id: string
  name: string
  url: string
  target_lang: string
  created_at: number
  updated_at: number
  pages: number
  paragraphs: number
  translated: number // 訳し終えた段落の数
  has_summary: boolean
  terms: string[] // 説明した語
  pdf_bytes: number
  data_bytes: number // 段落・訳・要約・説明の大きさ
}

export interface LibraryListResponse {
  papers: LibraryPaperSummary[] // 新しい順
  path: string // 保存しているファイルの場所
  bytes: number // そのファイルの大きさ
}
