// 翻訳した論文の履歴。ブラウザの IndexedDB に保存する（サーバーには送らない）。
// Colab のサーバーは止めると中身が消えるので、履歴はブラウザ側に置く。そのブラウザでだけ見られる。
import type { TermEntry } from './terms'
import type { PrepareResponse } from './types'

/** 履歴の1件。元の PDF は大きいので別のストア（files）に同じ id で置く */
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
export async function addPaper(record: PaperRecord, file: File): Promise<void> {
  // ブラウザが容量不足のときに勝手に消さないよう頼む（断られても保存はできる）
  navigator.storage?.persist?.().catch(() => {})
  await tx([PAPERS, FILES], 'readwrite', (t) => {
    t.objectStore(PAPERS).put(record)
    t.objectStore(FILES).put(file, record.id)
  })
}

/** 訳・要約・用語が増えたときに上書きする（PDF はそのまま） */
export function updatePaper(record: PaperRecord): Promise<void> {
  return tx([PAPERS], 'readwrite', (t) => {
    t.objectStore(PAPERS).put(record)
  })
}

/** 新しい順の一覧 */
export async function listPapers(): Promise<PaperRecord[]> {
  const all = await tx<PaperRecord[]>([PAPERS], 'readonly', (t) => t.objectStore(PAPERS).getAll())
  return all.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function loadFile(record: PaperRecord): Promise<File | null> {
  const blob = await tx<Blob | undefined>([FILES], 'readonly', (t) => t.objectStore(FILES).get(record.id))
  return blob ? new File([blob], record.name, { type: 'application/pdf' }) : null
}

export function deletePaper(id: string): Promise<void> {
  return tx([PAPERS, FILES], 'readwrite', (t) => {
    t.objectStore(PAPERS).delete(id)
    t.objectStore(FILES).delete(id)
  })
}

/** 保存してある PDF の大きさ（バイト）を id ごとに返す */
export async function fileSizes(): Promise<Map<string, number>> {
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
export function clearAll(): Promise<void> {
  return tx([PAPERS, FILES], 'readwrite', (t) => {
    t.objectStore(PAPERS).clear()
    t.objectStore(FILES).clear()
  })
}
