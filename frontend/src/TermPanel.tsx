import type { Messages } from './i18n'
import { isDummyExplanation, type TermEntry } from './terms'
import type { ExplainSource } from './types'

/** 説明のために調べた資料（番号は説明の中の [1] などに対応する） */
export function SourceList({ sources, t }: { sources?: ExplainSource[]; t: Messages }) {
  if (!sources || sources.length === 0) return null
  return (
    <div className="sources">
      <span className="eyebrow">{t.sources}</span>
      <ol>
        {sources.map((s) => (
          <li key={s.url}>
            <a href={s.url} target="_blank" rel="noopener noreferrer">
              {s.title}
            </a>{' '}
            <span className="muted">{s.kind === 'wikipedia' ? 'Wikipedia' : t.sourcePaper}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** 選んだ語の説明（PC では右側の列、狭い画面では下から出るドロワー） */
export default function TermPanel({
  entry,
  onClose,
  onRetry,
  t,
}: {
  entry: TermEntry | null
  onClose: () => void
  onRetry: (entry: TermEntry) => void // 説明を取り直す
  t: Messages
}) {
  return (
    <aside className={`term-panel${entry ? ' open' : ''}`} aria-label={t.termPanel}>
      {entry ? (
        <>
          <div className="term-panel-head">
            <span className="eyebrow">{t.termPanel}</span>
            <button className="icon-button" onClick={onClose} aria-label={t.close}>
              ×
            </button>
          </div>
          <h3 className="term-title">{entry.term}</h3>
          {entry.status === 'loading' && (
            <p className="muted">
              <span className="spinner" aria-hidden /> {t.explaining}
            </p>
          )}
          {entry.status === 'error' && <p className="notice error">
              {t.explainFailed}
              {entry.explanation}
            </p>}
          {entry.status === 'done' && (
            <>
              {isDummyExplanation(entry.explanation) && (
                <p className="notice warn">{t.explainDummy}</p>
              )}
              <p className="term-body">{entry.explanation}</p>
              <SourceList sources={entry.sources} t={t} />
            </>
          )}
          {entry.status !== 'loading' && (
            <button className="btn small" onClick={() => onRetry(entry)}>
              {t.explainRetry}
            </button>
          )}
          {entry.contexts.length > 0 && (
            <details className="evidence">
              <summary>{t.evidence(entry.contexts.length)}</summary>
              {entry.contexts.map((c, i) => (
                <blockquote key={i}>{c}</blockquote>
              ))}
            </details>
          )}
        </>
      ) : (
        <div className="term-panel-empty">
          <span className="eyebrow">{t.termPanel}</span>
          <p>
            {t.panelEmpty1a}
            <strong>{t.panelEmpty1b}</strong>
            {t.panelEmpty1c}
          </p>
          <p>{t.panelEmpty2}</p>
        </div>
      )}
    </aside>
  )
}
