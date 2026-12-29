import { useCallback, useEffect, useMemo, useState } from 'react'
import { AGENT_META } from '../../../shared/defaults'
import type { SkillCatalogEntry, SkillDetail } from '../../../shared/types'
import { formatIpcError } from '../utils'

interface Props {
  workdir: string
}

const SCOPE_LABEL: Record<string, string> = { project: '项目', user: '用户' }

export function SkillsPage({ workdir }: Props): JSX.Element {
  const [catalog, setCatalog] = useState<SkillCatalogEntry[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<SkillDetail | null>(null)
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [detailLoading, setDetailLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  const refresh = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    void window.panel
      .getSkillCatalog(workdir)
      .then((list) => {
        if (cancelled) return
        const safe = Array.isArray(list) ? list : []
        setCatalog(safe)
        setSelected((prev) => (prev && safe.some((s) => s.name === prev) ? prev : (safe[0]?.name ?? null)))
      })
      .catch((err) => {
        if (cancelled) return
        setCatalog([])
        setSelected(null)
        setError(formatIpcError(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [workdir, tick])

  useEffect(() => {
    if (!selected) {
      setDetail(null)
      setDetailError(null)
      return
    }
    let cancelled = false
    setDetailLoading(true)
    setDetailError(null)
    void window.panel
      .getSkillDetail(workdir, selected)
      .then((d) => {
        if (cancelled) return
        setDetail(d)
        if (!d.ok) setDetailError(d.error ?? '读取技能详情失败')
      })
      .catch((err) => {
        if (cancelled) return
        setDetail(null)
        setDetailError(formatIpcError(err))
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [workdir, selected, tick])

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return catalog
    return catalog.filter(
      (s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)
    )
  }, [catalog, search])

  const reveal = (p?: string): void => {
    if (!p) return
    void window.panel.revealPath(p).catch((err) => setDetailError(formatIpcError(err)))
  }

  return (
    <div className="page-scroll skills-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">技能</h1>
          <div className="page-sub">
            聚合当前工作区四个 Agent 的 SKILL.md（项目 / 用户目录），同名技能自动合并来源。
          </div>
        </div>
        <button type="button" className="btn" disabled={loading} onClick={refresh}>
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>
      <div className="skills-workspace" title={workdir || undefined}>
        当前工作区：<b>{workdir || '未选择（仅显示用户级技能）'}</b>
      </div>
      {error && <div className="page-error">{error}</div>}
      <div className="skills-layout">
        <section className="skills-list-pane">
          <input
            className="input skills-search"
            placeholder="搜索技能名称或描述…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="skills-list">
            {loading && catalog.length === 0 && <div className="dim skills-empty">加载中…</div>}
            {!loading && visible.length === 0 && (
              <div className="dim skills-empty">{catalog.length === 0 ? '未发现技能' : '没有匹配的技能'}</div>
            )}
            {visible.map((s) => (
              <button
                key={s.name}
                type="button"
                className={`skill-row ${selected === s.name ? 'active' : ''}`}
                onClick={() => setSelected(s.name)}
              >
                <div className="skill-row-top">
                  <span className="skill-row-name">{s.name}</span>
                  <span className={`scope-tag scope-${s.scope}`}>{SCOPE_LABEL[s.scope] ?? s.scope}</span>
                </div>
                <div className="skill-row-desc">{s.description || '（无描述）'}</div>
                <div className="skill-row-agents">
                  {s.agents.map((a) => (
                    <span key={a} className={`badge badge-${a}`}>
                      {AGENT_META[a]?.shortLabel ?? a}
                    </span>
                  ))}
                </div>
              </button>
            ))}
          </div>
        </section>

        <section className="skills-detail-pane">
          {!selected ? (
            <div className="skills-empty-detail dim">选择左侧技能查看详情</div>
          ) : detailLoading && !detail ? (
            <div className="skills-empty-detail dim">加载详情中…</div>
          ) : detailError ? (
            <div className="page-error">{detailError}</div>
          ) : detail && detail.ok ? (
            <>
              <div className="skills-detail-head">
                <div className="skills-detail-title-row">
                  <h2>{detail.name ?? selected}</h2>
                  {detail.scope && (
                    <span className={`scope-tag scope-${detail.scope}`}>{SCOPE_LABEL[detail.scope] ?? detail.scope}</span>
                  )}
                  <button
                    type="button"
                    className="btn sm"
                    style={{ marginLeft: 'auto' }}
                    disabled={!detail.filePath}
                    onClick={() => reveal(detail.filePath)}
                  >
                    打开所在目录
                  </button>
                </div>
                <div className="skills-detail-desc">{detail.description || '（无描述）'}</div>
                <div className="skills-sources">
                  {(detail.sources ?? []).map((src, i) => (
                    <div key={`${src.agent}-${src.filePath}-${i}`} className="skill-source-row">
                      <span className={`badge badge-${src.agent}`}>{AGENT_META[src.agent]?.shortLabel ?? src.agent}</span>
                      <span className={`scope-tag scope-${src.scope}`}>{SCOPE_LABEL[src.scope] ?? src.scope}</span>
                      <span className="skill-source-path" title={src.filePath}>
                        {src.filePath}
                      </span>
                      <button type="button" className="btn sm" onClick={() => reveal(src.filePath)}>
                        定位
                      </button>
                    </div>
                  ))}
                </div>
              </div>
              <pre className="pre skills-content">{detail.content ?? ''}</pre>
            </>
          ) : (
            <div className="skills-empty-detail dim">暂无详情</div>
          )}
        </section>
      </div>
    </div>
  )
}
