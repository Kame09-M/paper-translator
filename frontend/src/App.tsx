import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ParallelView from './ParallelView'
import PdfPages from './PdfPages'
import StorageView from './StorageView'
import SummaryView from './SummaryView'
import TermPanel, { SourceList } from './TermPanel'
import { explainTerm, exportPdf, fetchPdf, health, prepare, summarize, translateBatch } from './api'
import {
  browserStore,
  serverStore,
  type PaperRecord,
  type PaperStore,
  type PaperSummary,
  type StorageInfo,
} from './history'
import { loadUiLang, MESSAGES, saveUiLang, type Messages, type UiLang } from './i18n'
import { LANGUAGES, langLabel } from './languages'
import { buildContexts, paragraphAtSelection } from './selection'
import { isDummyExplanation, isDummySummary, normalizeTerm, termPattern, type TermEntry } from './terms'
import type { PrepareResponse } from './types'

// 開発中（Vite の dev サーバー）は手元の API。ビルドして Colab から配信したときは、
// 画面を配信しているサーバー自身が API なので、そのオリジンを使う（URL を手で入れなくてよい）
const DEFAULT_API = import.meta.env.DEV ? 'http://localhost:8000' : window.location.origin

function loadApiUrl(): string {
  try {
    return localStorage.getItem('apiUrl') || DEFAULT_API
  } catch {
    return DEFAULT_API
  }
}

function loadGeminiKey(): string {
  try {
    return localStorage.getItem('geminiApiKey') ?? ''
  } catch {
    return ''
  }
}

/** Gemini のキーはこのブラウザにだけ保存する（リポジトリやサーバーには保存しない） */
function saveGeminiKey(key: string) {
  try {
    if (key) localStorage.setItem('geminiApiKey', key)
    else localStorage.removeItem('geminiApiKey')
  } catch {
    // 保存できなくても、この画面を開いている間は使える
  }
}

function saveApiUrl(url: string) {
  try {
    localStorage.setItem('apiUrl', url)
  } catch {
    // 保存できなくても動作には影響しない
  }
}

const isNetworkError = (e: unknown) =>
  e instanceof TypeError || /failed to fetch|networkerror|load failed/i.test((e as Error)?.message ?? '')

/** 通信エラーを読み手向けの文にする */
function friendlyError(e: unknown, t: Messages): string {
  if (isNetworkError(e)) return t.networkError
  return (e as Error)?.message ?? String(e)
}

const isHttpUrl = (s: string) => {
  try {
    const u = new URL(s.trim())
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

// 1回にまとめて訳す段落数。16 で1つずつの3倍以上速く、訳は変わらない（docs/DESIGN.md）
const BATCH_SIZE = 16

type Stage = 'idle' | 'fetching' | 'preparing' | 'translating' | 'done' | 'error'
type Tab = 'summary' | 'full' | 'terms'
type ApiStatus = { ok: boolean; mock: boolean; library: boolean; error?: string } | null

function UiLangSwitch({ uiLang, setUiLang, t }: { uiLang: UiLang; setUiLang: (l: UiLang) => void; t: Messages }) {
  return (
    <div className="segmented small" role="group" aria-label={t.uiLanguage}>
      {(
        [
          ['ja', '日本語'],
          ['en', 'English'],
        ] as [UiLang, string][]
      ).map(([code, label]) => (
        <button
          key={code}
          className={uiLang === code ? 'active' : ''}
          aria-pressed={uiLang === code}
          onClick={() => setUiLang(code)}
          lang={code}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function Settings({
  apiUrl,
  setApiUrl,
  geminiKey,
  setGeminiKey,
  apiStatus,
  onCheck,
  t,
}: {
  apiUrl: string
  setApiUrl: (s: string) => void
  geminiKey: string
  setGeminiKey: (s: string) => void
  apiStatus: ApiStatus
  onCheck: () => void
  t: Messages
}) {
  return (
    <details className="settings">
      <summary>
        {t.settings}
        {apiStatus && (
          <span className={`dot ${apiStatus.ok ? (apiStatus.mock ? 'warn' : 'ok') : 'ng'}`} aria-hidden />
        )}
      </summary>
      <div className="settings-body">
        <label className="field">
          <span>API URL</span>
          <div className="row">
            <input value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} onBlur={onCheck} />
            <button className="btn secondary" onClick={onCheck}>
              {t.check}
            </button>
          </div>
          {apiStatus && (
            <small className={apiStatus.ok ? 'muted' : 'error-text'}>
              {apiStatus.ok ? (apiStatus.mock ? t.apiOkMock : t.apiOk) : (apiStatus.error ?? t.networkError)}
            </small>
          )}
        </label>
        <label className="field">
          <span>{t.geminiKey}</span>
          <input
            type="password"
            autoComplete="off"
            placeholder={t.geminiKeyPlaceholder}
            value={geminiKey}
            onChange={(e) => setGeminiKey(e.target.value.trim())}
          />
          <small className="muted">{t.geminiKeyHelp}</small>
        </label>
      </div>
    </details>
  )
}

export default function App() {
  const [uiLang, setUiLangState] = useState<UiLang>(loadUiLang)
  const t = MESSAGES[uiLang]
  const [apiUrl, setApiUrl] = useState(loadApiUrl)
  const [apiStatus, setApiStatus] = useState<ApiStatus>(null)
  const [geminiKey, setGeminiKeyState] = useState(loadGeminiKey)

  const [inputMode, setInputMode] = useState<'pdf' | 'url'>('pdf')
  const [file, setFile] = useState<File | null>(null)
  const [url, setUrl] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const [lang, setLang] = useState(LANGUAGES[0].code)

  const [docFile, setDocFile] = useState<File | null>(null) // 表示中の PDF（翻訳開始時のファイル）
  const [docUrl, setDocUrl] = useState('') // URL から読み込んだときの元のページ
  const [doc, setDoc] = useState<PrepareResponse | null>(null)
  const [translations, setTranslations] = useState<(string | null)[]>([])
  const [summary, setSummary] = useState('')
  const [summaryStatus, setSummaryStatus] = useState<'loading' | 'done' | 'error'>('loading')
  const [summaryError, setSummaryError] = useState('')
  const [stage, setStage] = useState<Stage>('idle')
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)

  // 履歴。サーバーが保存できるとき（手元の Mac）はサーバーの SQLite、そうでなければこのブラウザの IndexedDB。
  // paperRef は表示中の論文の保存先と、そこでの id など
  const [history, setHistory] = useState<PaperSummary[]>([])
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null)
  const [historyFailed, setHistoryFailed] = useState(false)
  const [showStorage, setShowStorage] = useState(false) // 入力画面の代わりに「保存データ」を出す
  const paperRef = useRef<{ store: PaperStore; rec: Pick<PaperRecord, 'id' | 'name' | 'url' | 'createdAt'> } | null>(
    null,
  )
  const savedRef = useRef('') // 最後に保存した中身（同じ中身を書き直さないため）
  const saveChainRef = useRef<Promise<void>>(Promise.resolve()) // 保存を順番に送る（古い内容で上書きしないため）

  const [tab, setTab] = useState<Tab>('full')
  const [view, setView] = useState<'parallel' | 'pdf'>('pdf')

  // 選択中の語と「説明」ボタンの位置（画面座標）
  const [selection, setSelection] = useState<{ term: string; at: number | null; x: number; y: number } | null>(null)
  const [terms, setTerms] = useState<TermEntry[]>([])
  const [activeTerm, setActiveTerm] = useState<string | null>(null) // normalizeTerm した語
  const abortRef = useRef<AbortController | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const doneCount = translations.filter((tr) => tr !== null).length
  const busy = stage === 'fetching' || stage === 'preparing' || stage === 'translating'

  const setUiLang = (l: UiLang) => {
    setUiLangState(l)
    saveUiLang(l)
  }

  useEffect(() => {
    document.documentElement.lang = uiLang
  }, [uiLang])

  const setGeminiKey = (k: string) => {
    setGeminiKeyState(k)
    saveGeminiKey(k)
  }

  const checkApi = useCallback(async (target: string) => {
    saveApiUrl(target)
    try {
      const h = await health(target)
      setApiStatus({ ok: true, mock: h.mock, library: !!h.library })
    } catch (e) {
      setApiStatus({
        ok: false,
        mock: false,
        library: false,
        error: isNetworkError(e) ? undefined : (e as Error).message,
      })
    }
  }, [])

  useEffect(() => {
    checkApi(loadApiUrl())
  }, [checkApi])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveTerm(null)
        setSelection(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // 保存先。接続確認が終わるまでは決めない（null）
  const store = useMemo<PaperStore | null>(() => {
    if (!apiStatus) return null
    return apiStatus.ok && apiStatus.library ? serverStore(apiUrl) : browserStore()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 入力中の URL ではなく、確認した結果で切り替える
  }, [apiStatus])

  const refreshHistory = useCallback(() => {
    if (!store) return
    store
      .list()
      .then(({ papers, info }) => {
        setHistory(papers)
        setStorageInfo(info)
      })
      .catch(() => {
        setHistory([]) // IndexedDB が使えないブラウザなどでは履歴なしで動く
        setStorageInfo(null)
      })
  }, [store])

  useEffect(refreshHistory, [refreshHistory])

  // 訳・要約・用語が増えるたびに履歴へ保存する（翻訳の途中で閉じても、そこまでは残る）
  useEffect(() => {
    const current = paperRef.current
    if (!doc || !current) return
    const doneTerms = terms.filter((x) => x.status === 'done')
    const snapshot = JSON.stringify([translations, summary, doneTerms])
    if (snapshot === savedRef.current) return
    savedRef.current = snapshot
    const rec: PaperRecord = { ...current.rec, updatedAt: Date.now(), doc, translations, summary, terms: doneTerms }
    saveChainRef.current = saveChainRef.current
      .then(() => current.store.update(rec))
      .catch(() => setHistoryFailed(true))
  }, [doc, translations, summary, terms])

  function pickFile(f: File | null | undefined) {
    if (!f) return
    if (f.type !== 'application/pdf' && !f.name.toLowerCase().endsWith('.pdf')) {
      setError(t.notPdf)
      return
    }
    setError('')
    setFile(f)
  }

  async function run() {
    if (busy) return
    if (inputMode === 'pdf' && !file) return
    if (inputMode === 'url' && !isHttpUrl(url)) {
      setError(t.urlInvalid)
      return
    }
    abortRef.current?.abort() // 前回の翻訳が続いていれば止める
    const controller = new AbortController()
    abortRef.current = controller
    saveApiUrl(apiUrl)
    setError('')
    setDoc(null)
    setTranslations([])
    setSummary('')
    setSummaryError('')
    setSummaryStatus('loading')
    setTerms([])
    setActiveTerm(null)
    setTab('full')

    // 0. URL のときは、サーバーに PDF を取ってきてもらう
    let pdfFile: File
    if (inputMode === 'url') {
      setStage('fetching')
      try {
        pdfFile = await fetchPdf(apiUrl, url.trim(), controller.signal)
      } catch (e) {
        if (controller.signal.aborted) return
        const status = (e as { status?: number }).status
        const detail =
          status === 404 || status === 405 ? t.fetchNotSupported : friendlyError(e, t)
        setError(detail === t.networkError || detail === t.fetchNotSupported ? detail : `${t.fetchFailed} ${detail}`)
        setStage('idle')
        return
      }
    } else {
      pdfFile = file as File
    }

    // 1. 段落を取り出す（数秒）
    setStage('preparing')
    let prepared: PrepareResponse
    try {
      prepared = await prepare(apiUrl, pdfFile, lang)
    } catch (e) {
      if (controller.signal.aborted) return
      const msg = friendlyError(e, t) // サーバーの応答は「PDF を読めませんでした: …」などすでに文になっている
      setError(msg === t.networkError || msg.startsWith('PDF') ? msg : `${t.prepareFailed} ${msg}`)
      setStage('idle')
      return
    }
    if (controller.signal.aborted) return
    const untranslated = prepared.paragraphs.map(() => null)
    const sourceUrl = inputMode === 'url' ? url.trim() : ''
    // 履歴に保存してから訳し始める（訳が増えるたびの保存に id が要るため。手元への保存なので速い）
    paperRef.current = null
    savedRef.current = JSON.stringify([untranslated, '', []])
    setHistoryFailed(false)
    if (store) {
      try {
        const rec = await store.add(pdfFile, { name: pdfFile.name, url: sourceUrl }, prepared)
        paperRef.current = { store, rec }
      } catch {
        setHistoryFailed(true)
      }
    }
    if (controller.signal.aborted) return
    setDocFile(pdfFile)
    setDocUrl(sourceUrl)
    setDoc(prepared)
    setTranslations(untranslated)
    setStage('translating')

    fetchSummary(prepared, controller)
    await translateRest(prepared, untranslated, controller)
  }

  /** 要約は翻訳と並行して取る */
  function fetchSummary(prepared: PrepareResponse, controller: AbortController) {
    setSummaryError('')
    setSummaryStatus('loading')
    summarize(
      apiUrl,
      { target_lang: prepared.target_lang, paragraphs: prepared.paragraphs.map((p) => p.source) },
      geminiKey,
      controller.signal,
    )
      .then((res) => {
        setSummary(res.summary)
        setSummaryStatus('done')
      })
      .catch((e) => {
        if (controller.signal.aborted) return
        setSummaryError(friendlyError(e, t))
        setSummaryStatus('error')
      })
  }

  /** まだ訳していない段落を、BATCH_SIZE 個ずつまとめて順に訳す（直前の段落は渡さない） */
  async function translateRest(
    prepared: PrepareResponse,
    current: (string | null)[],
    controller: AbortController,
  ) {
    const todo = prepared.paragraphs.filter((p) => current[p.id] == null)
    for (let k = 0; k < todo.length; k += BATCH_SIZE) {
      const chunk = todo.slice(k, k + BATCH_SIZE)
      try {
        const res = await translateBatch(
          apiUrl,
          { texts: chunk.map((p) => p.source), target_lang: prepared.target_lang },
          controller.signal,
        )
        if (controller.signal.aborted) return
        const got = new Map(chunk.map((p, j) => [p.id, res.translations[j] ?? null]))
        setTranslations((ts) => ts.map((tr, i) => got.get(i) ?? tr))
      } catch (e) {
        if (controller.signal.aborted) return
        const status = (e as { status?: number })?.status
        const detail = status === 404 || status === 405 ? t.batchNotSupported : friendlyError(e, t)
        setError(`${t.translateFailed(chunk[0].id + 1)} ${detail}`)
        setStage('error')
        return
      }
    }
    setStage('done')
  }

  /** 要約だけ取り直す（翻訳中ならその処理といっしょに止まるよう、同じ controller を使う） */
  function retrySummary() {
    if (!doc) return
    let controller = abortRef.current
    if (!busy || !controller || controller.signal.aborted) {
      controller = new AbortController()
      abortRef.current = controller
    }
    fetchSummary(doc, controller)
  }

  /** 途中で止まった翻訳の続きを訳す（エラーで止まったとき、履歴から開いたとき） */
  async function resume() {
    if (!doc || busy) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    saveApiUrl(apiUrl)
    setError('')
    setStage('translating')
    if (!summary || isDummySummary(summary)) fetchSummary(doc, controller)
    await translateRest(doc, translations, controller)
  }

  /** 履歴の論文を開く */
  async function openPaper(item: PaperSummary) {
    if (busy || !store) return
    const [rec, f] = await Promise.all([
      store.get(item.id).catch(() => null),
      store.pdf(item).catch(() => null),
    ])
    if (!rec || !f) {
      setError(t.historyOpenFailed)
      return
    }
    abortRef.current?.abort()
    setShowStorage(false)
    paperRef.current = { store, rec: { id: rec.id, name: rec.name, url: rec.url, createdAt: rec.createdAt } }
    savedRef.current = JSON.stringify([rec.translations, rec.summary, rec.terms])
    setHistoryFailed(false)
    setDocFile(f)
    setDocUrl(rec.url)
    setDoc(rec.doc)
    setTranslations(rec.translations)
    setSummary(rec.summary)
    setSummaryStatus(rec.summary ? 'done' : 'error')
    setSummaryError(rec.summary ? '' : t.summaryNotSaved)
    setTerms(rec.terms)
    setActiveTerm(null)
    setTab('full')
    setError('')
    setStage(rec.translations.every((tr) => tr !== null) ? 'done' : 'error')
  }

  async function removePaper(item: PaperSummary) {
    if (!store || !window.confirm(t.historyConfirmDelete(item.name))) return
    await store.remove(item.id).catch(() => setError(t.historyDeleteFailed))
    refreshHistory()
  }

  /** 別の論文を読み込む: 進行中の処理を止めて入力画面に戻る（選んだ言語と入力方法は残す） */
  function reset() {
    if (stage === 'translating' && !window.confirm(t.confirmAbort)) return
    abortRef.current?.abort()
    paperRef.current = null
    refreshHistory()
    setDoc(null)
    setDocFile(null)
    setDocUrl('')
    setFile(null)
    setTranslations([])
    setSummary('')
    setTerms([])
    setActiveTerm(null)
    setSelection(null)
    setError('')
    setStage('idle')
  }

  /** 訳し終えた段落を訳文に置き換えた PDF を、サーバーに作ってもらって保存する */
  const downloadPdf = async () => {
    if (!doc || !docFile || exporting) return
    const done = doc.paragraphs.flatMap((p) => {
      const translation = translations[p.id]
      return translation ? [{ page: p.page, bbox: p.bbox, translation }] : []
    })
    setExporting(true)
    setError('')
    try {
      const blob = await exportPdf(apiUrl, docFile, done)
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `${docFile.name.replace(/\.pdf$/i, '')}.${doc.target_lang}.pdf`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    } catch (e) {
      const msg = friendlyError(e, t)
      const status = (e as { status?: number })?.status
      const old = status === 404 || status === 405 // 古い版のサーバーにはこの API がない
      setError(msg === t.networkError ? msg : old ? t.downloadNotSupported : `${t.downloadFailed} ${msg}`)
    } finally {
      setExporting(false)
    }
  }

  /** 本文で文字を選んだら、その近くに「説明」ボタンを出す */
  function onTextMouseUp() {
    if (!doc) return
    const sel = window.getSelection()
    const term = sel?.toString().replace(/\s+/g, ' ').trim() ?? ''
    if (!sel || sel.rangeCount === 0 || term.length === 0 || term.length > 80) {
      setSelection(null)
      return
    }
    const range = sel.getRangeAt(0)
    const r = range.getBoundingClientRect()
    const x = Math.min(r.left, window.innerWidth - 300)
    setSelection({ term, at: paragraphAtSelection(range, doc.paragraphs), x: Math.max(8, x), y: r.bottom + 6 })
  }

  async function explainSelection() {
    if (!doc || !selection) return
    const { term, at } = selection
    setSelection(null)
    window.getSelection()?.removeAllRanges()
    const key = normalizeTerm(term)
    setActiveTerm(key)
    const existing = terms.find((x) => normalizeTerm(x.term) === key)
    if (existing && existing.status !== 'error') return // 説明済み（または生成中）ならそれを見せる

    const contexts = buildContexts(term, at, doc.paragraphs, translations)
    setTerms((ts) => [
      ...ts.filter((x) => normalizeTerm(x.term) !== key),
      { term, status: 'loading', explanation: '', contexts },
    ])
    await fetchExplanation(term, contexts)
  }

  /** 説明を取りに行き、その語の項目を書き換える（項目はあらかじめ terms に入れておく） */
  async function fetchExplanation(term: string, contexts: string[]) {
    if (!doc) return
    const key = normalizeTerm(term)
    const update = (patch: Partial<TermEntry>) =>
      setTerms((ts) => ts.map((x) => (normalizeTerm(x.term) === key ? { ...x, ...patch } : x)))
    try {
      const res = await explainTerm(apiUrl, { term, target_lang: doc.target_lang, contexts }, geminiKey)
      update({ status: 'done', explanation: res.explanation, sources: res.sources ?? [] })
    } catch (e) {
      update({ status: 'error', explanation: friendlyError(e, t) })
    }
  }

  /** 説明を取り直す（リサーチ機能より前の説明や、キーを入れる前のダミーの説明を新しくする）。
   *  根拠の段落は前回と同じものを使い、一覧での位置も変えない */
  async function retryTerm(entry: TermEntry) {
    if (entry.status === 'loading') return
    const key = normalizeTerm(entry.term)
    setTerms((ts) =>
      ts.map((x) =>
        normalizeTerm(x.term) === key ? { ...x, status: 'loading', explanation: '', sources: [] } : x,
      ),
    )
    await fetchExplanation(entry.term, entry.contexts)
  }

  const openTerm = (key: string) => {
    setActiveTerm(key)
    setTab((cur) => (cur === 'terms' ? 'full' : cur))
  }

  const pattern = useMemo(() => termPattern(terms), [terms])
  const activeEntry = terms.find((x) => normalizeTerm(x.term) === activeTerm) ?? null
  const pagesWithText = useMemo(() => [...new Set(doc?.paragraphs.map((p) => p.page) ?? [])], [doc])
  const title = docFile?.name.replace(/\.pdf$/i, '') ?? ''

  const topbar = (
    <header className="topbar">
      <span className="brand">PaperNavi</span>
      <div className="topbar-actions">
        <UiLangSwitch uiLang={uiLang} setUiLang={setUiLang} t={t} />
        <Settings
          apiUrl={apiUrl}
          setApiUrl={setApiUrl}
          geminiKey={geminiKey}
          setGeminiKey={setGeminiKey}
          apiStatus={apiStatus}
          onCheck={() => checkApi(apiUrl)}
          t={t}
        />
      </div>
    </header>
  )

  // ---------- 保存データ ----------
  if (!doc && showStorage) {
    return (
      <div className="app wide">
        {topbar}
        {error && <div className="notice error">{error}</div>}
        <StorageView
          papers={history}
          info={storageInfo}
          store={store}
          onOpen={openPaper}
          onDelete={removePaper}
          onChanged={refreshHistory}
          onError={setError}
          onClose={() => setShowStorage(false)}
          t={t}
          uiLang={uiLang}
        />
      </div>
    )
  }

  // ---------- 入力画面 ----------
  if (!doc) {
    const canRun = !busy && (inputMode === 'pdf' ? !!file : url.trim().length > 0)
    return (
      <div className="app">
        {topbar}

        <main className="landing">
          <h1>PaperNavi</h1>
          <p className="lead">{t.appDescription}</p>

          <div className="card input-card">
            <div className="tabs centered" role="tablist">
              {(
                [
                  ['url', t.tabUrl],
                  ['pdf', t.tabPdf],
                ] as ['url' | 'pdf', string][]
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  role="tab"
                  aria-selected={inputMode === mode}
                  className={inputMode === mode ? 'active' : ''}
                  onClick={() => {
                    setInputMode(mode)
                    setError('')
                  }}
                  disabled={busy}
                >
                  {label}
                </button>
              ))}
            </div>

            {inputMode === 'url' ? (
              <div className="input-pane">
                <input
                  type="url"
                  className="text-input"
                  placeholder="https://arxiv.org/abs/..."
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value)
                    setError('')
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') run()
                  }}
                  disabled={busy}
                  autoFocus
                />
                <small className="muted">{t.urlHelp}</small>
                <div className="notice info">{t.urlNote}</div>
              </div>
            ) : (
              <div className="input-pane">
                <div
                  className={`dropzone${dragOver ? ' over' : ''}${file ? ' has-file' : ''}`}
                  onDragOver={(e) => {
                    e.preventDefault()
                    setDragOver(true)
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault()
                    setDragOver(false)
                    pickFile(e.dataTransfer.files?.[0])
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click()
                  }}
                >
                  {file ? (
                    <>
                      <strong>{file.name}</strong>
                      <span className="muted">
                        {(file.size / 1024 / 1024).toFixed(1)} MB ・ {t.dropChange}
                      </span>
                    </>
                  ) : (
                    <>
                      <strong>{t.dropTitle}</strong>
                      <span className="muted">{t.dropSub}</span>
                    </>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/pdf"
                    hidden
                    onChange={(e) => {
                      pickFile(e.target.files?.[0])
                      e.target.value = ''
                    }}
                  />
                </div>
              </div>
            )}

            <label className="field">
              <span>{t.targetLang}</span>
              <select value={lang} onChange={(e) => setLang(e.target.value)} disabled={busy}>
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l[uiLang]}
                  </option>
                ))}
              </select>
            </label>

            {error && <div className="notice error">{error}</div>}
            {apiStatus?.ok && apiStatus.mock && <div className="notice warn">{t.mockWarning}</div>}

            <button className="btn primary wide" onClick={run} disabled={!canRun}>
              {busy ? (
                <>
                  <span className="spinner light" aria-hidden /> {stage === 'fetching' ? t.fetching : t.preparing}
                </>
              ) : (
                t.translate
              )}
            </button>
          </div>

          {history.length > 0 && (
            <section className="history">
              <div className="history-head">
                <h2>{t.historyTitle}</h2>
                <button className="link-button" onClick={() => setShowStorage(true)} disabled={busy}>
                  {t.storageLink}
                </button>
              </div>
              <p className="muted hint">{store?.kind === 'server' ? t.historyNoteServer : t.historyNote}</p>
              <ul>
                {history.map((rec) => (
                  <li key={rec.id}>
                    <button className="history-open" onClick={() => openPaper(rec)} disabled={busy}>
                      <strong>{rec.name.replace(/\.pdf$/i, '')}</strong>
                      <span className="muted">
                        {new Date(rec.updatedAt).toLocaleString(uiLang === 'ja' ? 'ja-JP' : 'en-US', {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })}
                        {' ・ '}
                        {t.sourceLangName} → {langLabel(rec.targetLang, uiLang)}
                        {' ・ '}
                        {t.historyProgress(rec.translated, rec.paragraphs)}
                      </span>
                    </button>
                    <button
                      className="history-delete"
                      onClick={() => removePaper(rec)}
                      disabled={busy}
                      aria-label={t.historyDelete}
                      title={t.historyDelete}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </main>
      </div>
    )
  }

  // ---------- 翻訳結果画面 ----------
  const targetLabel = langLabel(doc.target_lang, uiLang)
  return (
    <div className="app wide">
      {topbar}

      <div className="doc-head">
        <div className="doc-meta">
          <h1 className="doc-title" title={title}>
            {title}
          </h1>
          <div className="meta-row">
            <span className="chip">
              {t.sourceLangName} → {targetLabel}
            </span>
            <span className={`status-pill ${stage}`}>
              {stage === 'translating' && (
                <>
                  <span className="spinner" aria-hidden /> {t.translating(doneCount, translations.length)}
                </>
              )}
              {stage === 'done' && t.translateDone(translations.length)}
              {stage === 'error' && t.translateStopped(doneCount, translations.length)}
            </span>
            {stage === 'error' && (
              <button className="btn secondary" onClick={resume}>
                {t.resume}
              </button>
            )}
            {apiStatus?.mock && <span className="chip warn">{t.mockChip}</span>}
            {docUrl && (
              <a className="source-link" href={docUrl} target="_blank" rel="noopener noreferrer">
                {t.openOriginal} ↗
              </a>
            )}
          </div>
          {stage === 'translating' && (
            <div className="progress" aria-hidden>
              <div style={{ width: `${(doneCount / Math.max(1, translations.length)) * 100}%` }} />
            </div>
          )}
        </div>
        <button className="btn secondary" onClick={reset}>
          {t.loadAnother}
        </button>
      </div>

      {error && <div className="notice error">{error}</div>}
      {historyFailed && <div className="notice warn">{t.historyFailed}</div>}

      <nav className="tabs result-tabs" role="tablist">
        {(
          [
            ['summary', summaryStatus === 'loading' ? t.tabSummaryLoading : t.tabSummary],
            ['full', t.tabFull],
            ['terms', `${t.tabTerms}${terms.length ? ` (${terms.length})` : ''}`],
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? 'active' : ''}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </nav>

      {/* タブは hidden で隠すだけにして、切り替えても表示中の状態（PDF の描画・スクロール）を保つ */}
      <section hidden={tab !== 'summary'} className="tab-panel">
        <SummaryView
          status={summaryStatus}
          summary={summary}
          error={summaryError}
          onRetry={retrySummary}
          t={t}
        />
      </section>

      <section hidden={tab !== 'full'} className="tab-panel">
        <div className={`reader${view === 'pdf' ? ' full' : ''}`}>
          <div className="reader-main">
            <div className="reader-toolbar">
              <div className="segmented" role="group" aria-label={t.viewLabel}>
                <button className={view === 'pdf' ? 'active' : ''} onClick={() => setView('pdf')}>
                  {t.viewPdf}
                </button>
                <button className={view === 'parallel' ? 'active' : ''} onClick={() => setView('parallel')}>
                  {t.viewParallel}
                </button>
              </div>
              {view === 'parallel' && pagesWithText.length > 1 && (
                <select
                  className="page-jump"
                  value=""
                  onChange={(e) =>
                    document.getElementById(`page-${e.target.value}`)?.scrollIntoView({ behavior: 'smooth' })
                  }
                >
                  <option value="" disabled>
                    {t.jumpToPage}
                  </option>
                  {pagesWithText.map((p) => (
                    <option key={p} value={p}>
                      {t.page(p + 1)}
                    </option>
                  ))}
                </select>
              )}
              <button
                className="btn secondary"
                onClick={downloadPdf}
                disabled={!docFile || doneCount === 0 || exporting}
                title={t.downloadPdfTitle}
              >
                {exporting ? (
                  <>
                    <span className="spinner" aria-hidden /> {t.downloadingPdf}
                  </>
                ) : (
                  t.downloadPdf
                )}
              </button>
              <span className="muted hint">{t.selectHint}</span>
            </div>

            <div onMouseUp={onTextMouseUp}>
              <div hidden={view !== 'parallel'}>
                <ParallelView
                  paragraphs={doc.paragraphs}
                  translations={translations}
                  translating={stage === 'translating'}
                  pattern={pattern}
                  activeTerm={activeTerm}
                  onOpenTerm={openTerm}
                  sourceLabel={t.sourceLangName}
                  targetLabel={targetLabel}
                  t={t}
                />
              </div>
              <div hidden={view !== 'pdf'}>
                <p className="muted hint">{t.pdfHint}</p>
                {docFile && (
                  <PdfPages file={docFile} pages={doc.pages} paragraphs={doc.paragraphs} translations={translations} />
                )}
              </div>
            </div>
          </div>
          <TermPanel entry={activeEntry} onClose={() => setActiveTerm(null)} onRetry={retryTerm} t={t} />
        </div>
        {activeEntry && <div className="drawer-backdrop" onClick={() => setActiveTerm(null)} />}
      </section>

      <section hidden={tab !== 'terms'} className="tab-panel">
        {terms.length === 0 ? (
          <div className="state-box">{t.termsEmpty}</div>
        ) : (
          <ul className="term-list">
            {terms.map((x) => (
              <li key={x.term} className="card">
                <button className="term-list-head" onClick={() => openTerm(normalizeTerm(x.term))}>
                  {x.term}
                  <span className="muted">{t.showInText}</span>
                </button>
                {x.status === 'loading' && <p className="muted">{t.explaining}</p>}
                {x.status === 'error' && (
                  <p className="error-text">
                    {t.explainFailed}
                    {x.explanation}
                  </p>
                )}
                {x.status === 'done' && (
                  <>
                    <p className="term-body">
                      {isDummyExplanation(x.explanation) && <span className="chip warn">{t.dummy}</span>}{' '}
                      {x.explanation}
                    </p>
                    <SourceList sources={x.sources} t={t} />
                  </>
                )}
                {x.status !== 'loading' && (
                  <button className="btn small" onClick={() => retryTerm(x)}>
                    {t.explainRetry}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {selection && (
        <button
          className="explain-button"
          style={{ left: selection.x, top: selection.y }}
          onMouseDown={(e) => e.preventDefault()} // 押した瞬間に選択が外れないように
          onClick={explainSelection}
        >
          {t.explainButton(selection.term.length > 20 ? `${selection.term.slice(0, 20)}…` : selection.term)}
        </button>
      )}
    </div>
  )
}
