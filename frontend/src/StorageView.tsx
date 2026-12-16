import { useEffect, useState } from 'react'
import { clearAll, fileSizes, type PaperRecord } from './history'
import type { Messages, UiLang } from './i18n'
import { langLabel } from './languages'

/** バイト数を読みやすくする */
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(1)} GB`
}

const textBytes = (v: unknown) => new Blob([JSON.stringify(v)]).size

/** 保存データ（このブラウザの IndexedDB）の中身を一覧で見る画面 */
export default function StorageView({
  records,
  onOpen,
  onDelete,
  onChanged,
  onClose,
  t,
  uiLang,
}: {
  records: PaperRecord[]
  onOpen: (rec: PaperRecord) => void
  onDelete: (rec: PaperRecord) => void
  onChanged: () => void
  onClose: () => void
  t: Messages
  uiLang: UiLang
}) {
  const [sizes, setSizes] = useState<Map<string, number>>(new Map())
  const [usage, setUsage] = useState<{ used: number; quota: number } | null>(null)
  const [persisted, setPersisted] = useState<boolean | null>(null)

  useEffect(() => {
    fileSizes()
      .then(setSizes)
      .catch(() => setSizes(new Map()))
    navigator.storage
      ?.estimate?.()
      .then((e) => setUsage({ used: e.usage ?? 0, quota: e.quota ?? 0 }))
      .catch(() => setUsage(null))
    navigator.storage
      ?.persisted?.()
      .then(setPersisted)
      .catch(() => setPersisted(null))
  }, [records])

  const date = (ms: number) =>
    new Date(ms).toLocaleString(uiLang === 'ja' ? 'ja-JP' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' })

  /** 1件分を JSON で保存する（PDF 本体は含めない） */
  const exportJson = (rec: PaperRecord) => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify(rec, null, 2)], { type: 'application/json' }))
    a.download = `${rec.name.replace(/\.pdf$/i, '')}.${rec.doc.target_lang}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  const removeAll = async () => {
    if (!window.confirm(t.storageConfirmClear(records.length))) return
    await clearAll().catch(() => {})
    onChanged()
  }

  const totalPdf = [...sizes.values()].reduce((a, b) => a + b, 0)

  return (
    <section className="storage">
      <div className="storage-head">
        <h2>{t.storageTitle}</h2>
        <button className="btn secondary" onClick={onClose}>
          {t.storageBack}
        </button>
      </div>
      <p className="muted hint">{t.storageNote}</p>

      <dl className="storage-summary">
        <div>
          <dt>{t.storagePapers}</dt>
          <dd>{records.length}</dd>
        </div>
        <div>
          <dt>{t.storagePdfTotal}</dt>
          <dd>{formatBytes(totalPdf)}</dd>
        </div>
        {usage && (
          <div>
            <dt>{t.storageUsage}</dt>
            <dd>
              {formatBytes(usage.used)} / {formatBytes(usage.quota)}
            </dd>
          </div>
        )}
        {persisted !== null && (
          <div>
            <dt>{t.storagePersisted}</dt>
            <dd>{persisted ? t.storagePersistedYes : t.storagePersistedNo}</dd>
          </div>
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
                const done = rec.translations.filter((tr) => tr !== null).length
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
                          <dd>{rec.doc.pages.length}</dd>
                          <dt>{t.storageColTerms}</dt>
                          <dd>{rec.terms.length ? rec.terms.map((x) => x.term).join(', ') : '—'}</dd>
                        </dl>
                      </details>
                    </td>
                    <td>{langLabel(rec.doc.target_lang, uiLang)}</td>
                    <td className="num">
                      {done} / {rec.translations.length}
                    </td>
                    <td>{rec.summary ? t.storageYes : '—'}</td>
                    <td className="num">{rec.terms.length}</td>
                    <td className="num">{sizes.has(rec.id) ? formatBytes(sizes.get(rec.id) ?? 0) : '—'}</td>
                    <td className="num">{formatBytes(textBytes(rec))}</td>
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
