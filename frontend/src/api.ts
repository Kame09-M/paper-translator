import type {
  ExportParagraph,
  ExplainRequest,
  ExplainResponse,
  HealthResponse,
  PrepareResponse,
  SummarizeRequest,
  SummarizeResponse,
  TranslateBatchRequest,
  TranslateBatchResponse,
  TranslateParagraphRequest,
  TranslateParagraphResponse,
} from './types'

async function parse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`
    try {
      const body = await res.json()
      if (body?.detail) detail = String(body.detail)
    } catch {
      // JSON でないエラー応答はそのまま
    }
    throw Object.assign(new Error(detail), { status: res.status })
  }
  return res.json() as Promise<T>
}

const join = (base: string, path: string) => base.replace(/\/+$/, '') + path

function postJson<T>(
  baseUrl: string,
  path: string,
  body: unknown,
  signal?: AbortSignal,
  extraHeaders: Record<string, string> = {},
) {
  return fetch(join(baseUrl, path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
    signal,
  }).then((res) => parse<T>(res))
}

export async function health(baseUrl: string): Promise<HealthResponse> {
  return parse(await fetch(join(baseUrl, '/api/health')))
}

/** 画面で入力した Gemini のキーをヘッダーで送る（空ならサーバーの環境変数のキーを使う） */
const geminiHeaders = (key: string): Record<string, string> =>
  key ? { 'X-Gemini-Api-Key': key } : {}

/** PDF を段落（ページ番号・位置つき）にする（数秒） */
export async function prepare(
  baseUrl: string,
  file: File,
  targetLang: string,
): Promise<PrepareResponse> {
  const form = new FormData()
  form.append('file', file)
  form.append('target_lang', targetLang)
  return parse(await fetch(join(baseUrl, '/api/prepare'), { method: 'POST', body: form }))
}

/** 複数の段落をまとめて訳す（Mac の MPS で16段落あたり約10秒） */
export function translateBatch(
  baseUrl: string,
  req: TranslateBatchRequest,
  signal?: AbortSignal,
): Promise<TranslateBatchResponse> {
  return postJson(baseUrl, '/api/translate-batch', req, signal)
}

/** 1段落を訳す（本番で約10秒） */
export function translateParagraph(
  baseUrl: string,
  req: TranslateParagraphRequest,
  signal?: AbortSignal,
): Promise<TranslateParagraphResponse> {
  return postJson(baseUrl, '/api/translate-paragraph', req, signal)
}

export function summarize(
  baseUrl: string,
  req: SummarizeRequest,
  geminiKey: string,
  signal?: AbortSignal,
): Promise<SummarizeResponse> {
  return postJson(baseUrl, '/api/summarize', req, signal, geminiHeaders(geminiKey))
}

export function explainTerm(
  baseUrl: string,
  req: ExplainRequest,
  geminiKey: string,
): Promise<ExplainResponse> {
  return postJson(baseUrl, '/api/explain', req, undefined, geminiHeaders(geminiKey))
}

/** 論文の URL から PDF を取ってくる（サーバーが代わりに取る。ブラウザからは CORS で取れないサイトが多いため） */
export async function fetchPdf(baseUrl: string, url: string, signal?: AbortSignal): Promise<File> {
  const res = await fetch(join(baseUrl, `/api/fetch-pdf?url=${encodeURIComponent(url)}`), { signal })
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`
    try {
      const body = await res.json()
      if (body?.detail) detail = String(body.detail)
    } catch {
      // JSON でないエラー応答はそのまま
    }
    throw Object.assign(new Error(detail), { status: res.status })
  }
  const name = res.headers.get('X-Filename') || 'paper.pdf'
  return new File([await res.blob()], name, { type: 'application/pdf' })
}

/** 元の PDF の段落を訳文に置き換えた PDF を作ってもらう（訳し終えた段落だけ渡す。残りは原文のまま） */
export async function exportPdf(
  baseUrl: string,
  file: File,
  paragraphs: ExportParagraph[],
): Promise<Blob> {
  const form = new FormData()
  form.append('file', file)
  form.append('paragraphs', JSON.stringify(paragraphs))
  const res = await fetch(join(baseUrl, '/api/export-pdf'), { method: 'POST', body: form })
  if (!res.ok) await parse(res) // サーバーの detail を付けて投げる
  return res.blob()
}
