import type { PaperStore, PaperSummary, StorageInfo } from './history'
import type { Messages, UiLang } from './i18n'
import { langLabel } from './languages'

/** バイト数を読みやすくする */
function formatBytes(n: number | null | undefined): string {
  if (n == null) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(1)} GB`
}

/** 保存データ（サーバーの SQLite、またはこのブラウザの IndexedDB）の中身を一覧で見る画面 */
export default function StorageView({
  papers,
  info,
  store,
  onOpen,
  onDelete,
  onChanged,
  onError,
  onClose,
  t,
  uiLang,
}: {
  papers: PaperSummary[]
  info: StorageInfo | null
  store: PaperStore | null
  onOpen: (p: PaperSummary) => void
  onDelete: (p: PaperSummary) => void
  onChanged: () => void
  onError: (msg: string) => void
  onClose: () => void
  t: Messages
  uiLang: UiLang
}) {

  const date = (ms: number) =>
    new Date(ms).toLocaleString(uiLang === 'ja' ? 'ja-JP' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' })

  /** 1件分を JSON で保存する（PDF 本体は含めない） */
  const exportJson = async (item: PaperSummary) => {
    const rec = await store?.get(item.id).catch(() => null)
    if (!rec) {
      onError(t.historyOpenFailed)
      return
    }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify(rec, null, 2)], { type: 'application/json' }))
    a.download = `${rec.name.replace(/\.pdf$/i, '')}.${rec.doc.target_lang}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  const removeAll = async () => {
    if (!store || !window.confirm(t.storageConfirmClear(papers.length))) return
    await store.clear().catch(() => onError(t.historyDeleteFailed))
    onChanged()
  }

  const totalPdf = papers.reduce((a, p) => a + (p.pdfBytes ?? 0), 0)
  const records = papers

  return (
    <section className="storage">
      <div className="storage-head">
        <h2>{t.storageTitle}</h2>
        <button className="btn secondary" onClick={onClose}>
          {t.storageBack}
        </button>
      </div>
      <p className="muted hint">{info?.kind === 'server' ? t.storageNoteServer : t.storageNote}</p>

      <dl className="storage-summary">
        <div>
          <dt>{t.storagePapers}</dt>
          <dd>{records.length}</dd>
        </div>
        <div>
          <dt>{t.storagePdfTotal}</dt>
          <dd>{formatBytes(totalPdf)}</dd>
        </div>
        {info?.kind === 'server' && (
          <>
            <div>
              <dt>{t.storageFileSize}</dt>
              <dd>{formatBytes(info.usedBytes)}</dd>
            </div>
            <div className="wide">
              <dt>{t.storagePath}</dt>
              <dd className="path">{info.path}</dd>
            </div>
          </>
        )}
        {info?.kind === 'browser' && (
          <>
            <div>
              <dt>{t.storageUsage}</dt>
              <dd>
                {formatBytes(info.usedBytes)} / {formatBytes(info.quotaBytes)}
              </dd>
            </div>
            {info.persisted != null && (
              <div>
                <dt>{t.storagePersisted}</dt>
                <dd>{info.persisted ? t.storagePersistedYes : t.storagePersistedNo}</dd>
              </div>
            )}
          </>
        )}
      </dl>

      {records.length === 0 ? (
        <p className="muted">{t.storageEmpty}</p>
      ) : (
        <div className="storage-table-wrap">
          <table className="storage-table">
            <thead>
              <tr>
                <th>{t.storageColName}</th>
                <th>{t.storageColLang}</th>
                <th>{t.storageColProgress}</th>
                <th>{t.storageColSummary}</th>
                <th>{t.storageColTerms}</th>
                <th>{t.storageColPdf}</th>
                <th>{t.storageColData}</th>
                <th>{t.storageColUpdated}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {records.map((rec) => {
                return (
                  <tr key={rec.id}>
                    <td className="name">
                      <details>
                        <summary>{rec.name.replace(/\.pdf$/i, '')}</summary>
                        <dl className="storage-detail">
                          <dt>id</dt>
                          <dd>{rec.id}</dd>
                          <dt>{t.storageSource}</dt>
                          <dd>
                            {rec.url ? (
                              <a href={rec.url} target="_blank" rel="noopener noreferrer">
                                {rec.url}
                              </a>
                            ) : (
                              t.storageUploaded
                            )}
                          </dd>
                          <dt>{t.storageCreated}</dt>
                          <dd>{date(rec.createdAt)}</dd>
                          <dt>{t.storagePages}</dt>
                          <dd>{rec.pages}</dd>
                          <dt>{t.storageColTerms}</dt>
                          <dd>{rec.terms.length ? rec.terms.join(', ') : '—'}</dd>
                        </dl>
                      </details>
                    </td>
                    <td>{langLabel(rec.targetLang, uiLang)}</td>
                    <td className="num">
                      {rec.translated} / {rec.paragraphs}
                    </td>
                    <td>{rec.hasSummary ? t.storageYes : '—'}</td>
                    <td className="num">{rec.terms.length}</td>
                    <td className="num">{formatBytes(rec.pdfBytes)}</td>
                    <td className="num">{formatBytes(rec.dataBytes)}</td>
                    <td className="nowrap">{date(rec.updatedAt)}</td>
                    <td className="actions">
                      <button className="btn secondary" onClick={() => onOpen(rec)}>
                        {t.storageOpen}
                      </button>
                      <button className="btn secondary" onClick={() => exportJson(rec)} title={t.storageExportTitle}>
                        JSON
                      </button>
                      <button className="btn secondary danger" onClick={() => onDelete(rec)}>
                        {t.storageDelete}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {records.length > 0 && (
        <button className="btn secondary danger" onClick={removeAll}>
          {t.storageClear}
        </button>
      )}
    </section>
  )
}
