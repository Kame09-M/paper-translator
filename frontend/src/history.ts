// 翻訳した論文の履歴。保存先は2つ:
// - サーバーの SQLite（手元の Mac で start-mac.sh から起動したとき。/api/health の library が true）
// - ブラウザの IndexedDB（Colab など、サーバーに保存しないとき。そのブラウザでだけ見られる）
// 画面は PaperStore を通して使い、どちらに保存しているかを気にしない。
import type { TermEntry } from './terms'
import type { LibraryListResponse, LibraryPaper, PrepareResponse } from './types'

/** 履歴の1件（PDF 以外）。IndexedDB では元の PDF を別のストア（files）に同じ id で置く */
export interface PaperRecord {
  id: string
  name: string // 元の PDF のファイル名
  url: string // URL から読み込んだときの元のページ（アップロードなら空）
  createdAt: number // ms
  updatedAt: number
  doc: PrepareResponse
  translations: (string | null)[] // 段落の id 順。未翻訳は null
  summary: string // 取得できていなければ空
  terms: TermEntry[] // 説明を取得できた語だけ
}

const DB_NAME = 'papernavi'
const PAPERS = 'papers'
const FILES = 'files'

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore(PAPERS, { keyPath: 'id' })
      req.result.createObjectStore(FILES)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }).catch((e) => {
    dbPromise = null // 次の呼び出しでもう一度開く
    throw e
  })
  return dbPromise
}

/** 1回のトランザクションで操作し、書き込みが確定してから結果を返す */
async function tx<T>(
  stores: string[],
  mode: IDBTransactionMode,
  run: (t: IDBTransaction) => IDBRequest<T> | void,
): Promise<T> {
  const db = await openDb()
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(stores, mode)
    const req = run(t)
    t.oncomplete = () => resolve(req ? req.result : (undefined as T))
    t.onerror = () => reject(t.error)
    t.onabort = () => reject(t.error)
  })
}

/** 新しく読み込んだ論文を、元の PDF と一緒に保存する */
async function idbAdd(record: PaperRecord, file: File): Promise<void> {
  // ブラウザが容量不足のときに勝手に消さないよう頼む（断られても保存はできる）
  navigator.storage?.persist?.().catch(() => {})
  await tx([PAPERS, FILES], 'readwrite', (t) => {
    t.objectStore(PAPERS).put(record)
    t.objectStore(FILES).put(file, record.id)
  })
}

/** 訳・要約・用語が増えたときに上書きする（PDF はそのまま） */
function idbUpdate(record: PaperRecord): Promise<void> {
  return tx([PAPERS], 'readwrite', (t) => {
    t.objectStore(PAPERS).put(record)
  })
}

/** 新しい順の一覧 */
async function idbList(): Promise<PaperRecord[]> {
  const all = await tx<PaperRecord[]>([PAPERS], 'readonly', (t) => t.objectStore(PAPERS).getAll())
  return all.sort((a, b) => b.updatedAt - a.updatedAt)
}

async function idbFile(record: Pick<PaperRecord, 'id' | 'name'>): Promise<File | null> {
  const blob = await tx<Blob | undefined>([FILES], 'readonly', (t) => t.objectStore(FILES).get(record.id))
  return blob ? new File([blob], record.name, { type: 'application/pdf' }) : null
}

function idbDelete(id: string): Promise<void> {
  return tx([PAPERS, FILES], 'readwrite', (t) => {
    t.objectStore(PAPERS).delete(id)
    t.objectStore(FILES).delete(id)
  })
}

/** 保存してある PDF の大きさ（バイト）を id ごとに返す */
async function idbFileSizes(): Promise<Map<string, number>> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const sizes = new Map<string, number>()
    const t = db.transaction([FILES], 'readonly')
    const req = t.objectStore(FILES).openCursor()
    req.onsuccess = () => {
      const c = req.result
      if (!c) return
      sizes.set(String(c.key), (c.value as Blob).size)
      c.continue()
    }
    t.oncomplete = () => resolve(sizes)
    t.onerror = () => reject(t.error)
  })
}

/** 保存したものをすべて消す */
function idbClear(): Promise<void> {
  return tx([PAPERS, FILES], 'readwrite', (t) => {
    t.objectStore(PAPERS).clear()
    t.objectStore(FILES).clear()
  })
}

async function idbGet(id: string): Promise<PaperRecord | null> {
  const rec = await tx<PaperRecord | undefined>([PAPERS], 'readonly', (t) => t.objectStore(PAPERS).get(id))
  return rec ?? null
}

// ---------- 画面から使う形 ----------

/** 一覧用の1件（訳の本文は持たない） */
export interface PaperSummary {
  id: string
  name: string
  url: string
  targetLang: string
  createdAt: number
  updatedAt: number
  pages: number
  paragraphs: number
  translated: number // 訳し終えた段落の数
  hasSummary: boolean
  terms: string[] // 説明した語
  pdfBytes: number | null // 分からなければ null
  dataBytes: number // 段落・訳・要約・説明の大きさ
}

export interface StorageInfo {
  kind: 'server' | 'browser'
  path?: string // サーバーのとき、保存しているファイルの場所
  usedBytes: number | null
  quotaBytes?: number | null // ブラウザのとき、このサイトが使える上限
  persisted?: boolean | null // ブラウザのとき、容量不足でも消されない設定か
}

export interface PaperStore {
  kind: 'server' | 'browser'
  list(): Promise<{ papers: PaperSummary[]; info: StorageInfo }>
  /** 新しく読み込んだ論文を保存し、保存した1件（訳はすべて未翻訳）を返す */
  add(file: File, meta: { name: string; url: string }, doc: PrepareResponse): Promise<PaperRecord>
  /** 訳・要約・説明した語を上書きする */
  update(rec: PaperRecord): Promise<void>
  get(id: string): Promise<PaperRecord | null>
  pdf(rec: Pick<PaperRecord, 'id' | 'name'>): Promise<File | null>
  remove(id: string): Promise<void>
  clear(): Promise<void>
}

const textBytes = (v: unknown) => new Blob([JSON.stringify(v)]).size

function summarize(rec: PaperRecord, pdfBytes: number | null): PaperSummary {
  return {
    id: rec.id,
    name: rec.name,
    url: rec.url,
    targetLang: rec.doc.target_lang,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    pages: rec.doc.pages.length,
    paragraphs: rec.translations.length,
    translated: rec.translations.filter((tr) => tr !== null).length,
    hasSummary: !!rec.summary,
    terms: rec.terms.map((x) => x.term),
    pdfBytes,
    dataBytes: textBytes([rec.doc, rec.translations, rec.summary, rec.terms]),
  }
}

/** ブラウザの IndexedDB に保存する */
export function browserStore(): PaperStore {
  return {
    kind: 'browser',
    async list() {
      const [records, sizes] = await Promise.all([idbList(), idbFileSizes()])
      const estimate = await navigator.storage?.estimate?.().catch(() => null)
      const persisted = await navigator.storage?.persisted?.().catch(() => null)
      return {
        papers: records.map((r) => summarize(r, sizes.get(r.id) ?? null)),
        info: {
          kind: 'browser',
          usedBytes: estimate?.usage ?? null,
          quotaBytes: estimate?.quota ?? null,
          persisted: persisted ?? null,
        },
      }
    },
    async add(file, meta, doc) {
      const now = Date.now()
      const rec: PaperRecord = {
        id: `${now}-${Math.random().toString(36).slice(2)}`,
        ...meta,
        createdAt: now,
        updatedAt: now,
        doc,
        translations: doc.paragraphs.map(() => null),
        summary: '',
        terms: [],
      }
      await idbAdd(rec, file)
      return rec
    },
    update: (rec) => idbUpdate({ ...rec, updatedAt: Date.now() }),
    get: idbGet,
    pdf: idbFile,
    remove: idbDelete,
    clear: idbClear,
  }
}

/** API の形（snake_case）を画面の形にする */
function fromApi(p: LibraryPaper): PaperRecord {
  return {
    id: p.id,
    name: p.name,
    url: p.url,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    doc: p.doc,
    translations: p.translations,
    summary: p.summary,
    terms: p.terms as TermEntry[],
  }
}

async function check(res: Response): Promise<Response> {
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
  return res
}

/** サーバーの SQLite に保存する（/api/library） */
export function serverStore(baseUrl: string): PaperStore {
  const url = (path: string) => baseUrl.replace(/\/+$/, '') + '/api/library' + path
  return {
    kind: 'server',
    async list() {
      const body = (await (await check(await fetch(url('')))).json()) as LibraryListResponse
      return {
        papers: body.papers.map((p) => ({
          id: p.id,
          name: p.name,
          url: p.url,
          targetLang: p.target_lang,
          createdAt: p.created_at,
          updatedAt: p.updated_at,
          pages: p.pages,
          paragraphs: p.paragraphs,
          translated: p.translated,
          hasSummary: p.has_summary,
          terms: p.terms,
          pdfBytes: p.pdf_bytes,
          dataBytes: p.data_bytes,
        })),
        info: { kind: 'server', path: body.path, usedBytes: body.bytes },
      }
    },
    async add(file, meta, doc) {
      const form = new FormData()
      form.append('file', file)
      form.append('name', meta.name)
      form.append('url', meta.url)
      form.append('doc', JSON.stringify(doc))
      const res = await check(await fetch(url(''), { method: 'POST', body: form }))
      return fromApi((await res.json()) as LibraryPaper)
    },
    async update(rec) {
      await check(
        await fetch(url(`/${rec.id}`), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ translations: rec.translations, summary: rec.summary, terms: rec.terms }),
        }),
      )
    },
    async get(id) {
      const res = await fetch(url(`/${id}`))
      if (res.status === 404) return null
      return fromApi((await (await check(res)).json()) as LibraryPaper)
    },
    async pdf(rec) {
      const res = await fetch(url(`/${rec.id}/pdf`))
      if (res.status === 404) return null
      return new File([await (await check(res)).blob()], rec.name, { type: 'application/pdf' })
    },
    async remove(id) {
      await check(await fetch(url(`/${id}`), { method: 'DELETE' }))
    },
    async clear() {
      await check(await fetch(url(''), { method: 'DELETE' }))
    },
  }
}
