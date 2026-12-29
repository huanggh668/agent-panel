import { memo, useEffect, useRef, useState } from 'react'
import { AGENT_KINDS, AGENT_META } from '../../../shared/defaults'
import { getTheme, isThemeId, THEMES } from '../../../shared/themes'
import type {
  AgentKind,
  AlertChannel,
  AlertType,
  AppInfo,
  AppSettings,
  ProviderInfo,
  ProviderSnapshot,
  VersionInfo
} from '../../../shared/types'
import { formatIpcError, isImeComposing, isValidWebhookUrl, parseClampedInt } from '../utils'
import { ProviderEditor } from './ProviderEditor'
import { PricingSection } from './PricingSection'

const ALERT_TYPES: { key: AlertType; label: string }[] = [
  { key: 'interrupted', label: '异常中断（强）' },
  { key: 'waiting_timeout', label: '等待确认超时（强）' },
  { key: 'failed', label: '任务失败（强）' },
  { key: 'stuck', label: '疑似卡住（普通）' },
  { key: 'completed', label: '任务完成（普通）' }
]

const CHANNELS: { key: AlertChannel; label: string }[] = [
  { key: 'toast', label: '系统通知' },
  { key: 'tray', label: '托盘' },
  { key: 'sound', label: '提示音' },
  { key: 'webhook', label: 'Webhook' }
]

// 与主进程 validation.ts 的 clampInt 范围保持一致
const WAITING_PERMISSION_MINUTES = { min: 1, max: 120 }
const STUCK_MINUTES = { min: 1, max: 240 }
const DEDUPE_MINUTES = { min: 1, max: 240 }
const MAX_CONCURRENT = { min: 1, max: 20 }
const MAX_WEBHOOK_URL_LENGTH = 2048
const MAX_WEBHOOK_SECRET_LENGTH = 512
const MAX_UPGRADE_OUTPUT = 20_000
const WEBHOOK_URL_ERROR = 'Webhook URL 无效，请填写 http(s):// 开头的完整地址'

type Tab = 'alerts' | 'queue' | 'models' | 'versions' | 'integrations' | 'general'

interface Feedback {
  ok: boolean
  text: string
}

type NumField = 'waiting' | 'stuck' | 'dedupe' | 'max'

type NumInput = Record<NumField, string>

const NUM_FIELD_KEYS: NumField[] = ['waiting', 'stuck', 'dedupe', 'max']

const NUM_FIELD_META: Record<NumField, { label: string; min: number; max: number }> = {
  waiting: { label: '等待确认超时', ...WAITING_PERMISSION_MINUTES },
  stuck: { label: '疑似卡住', ...STUCK_MINUTES },
  dedupe: { label: '去重窗口', ...DEDUPE_MINUTES },
  max: { label: '并发上限', ...MAX_CONCURRENT }
}

function parseWebhookType(value: string): AppSettings['webhook']['type'] {
  return value === 'dingtalk' || value === 'feishu' || value === 'wecom' ? value : null
}

function defaultConfirmText(agent: AgentKind, name: string): string {
  switch (agent) {
    case 'claude':
      return `确定将 Claude 的默认配置设为「${name}」？\n将写入全局 ~/.claude/settings.json（先备份，保留未知键与既有 hooks）。`
    case 'codex':
      return `确定将 Codex 的默认配置设为「${name}」？\n将写入全局 ~/.codex 配置（config.toml / auth.json / 模型目录），先备份并保留其它配置。`
    case 'opencode':
      return `确定将 OpenCode 的默认配置设为「${name}」？\n将写入全局 ~/.config/opencode/opencode.json（已有 .jsonc 则写该文件），先备份并保留其它配置。`
    case 'pi':
      return `确定将 Pi 的默认配置设为「${name}」？\n将写入全局 ~/.omp/agent/models.json 与 config.yml 的 modelRoles.default，先备份并保留其它配置。`
  }
}

export const SettingsDialog = memo(function SettingsDialog({
  settings,
  providers,
  versions,
  appInfo,
  onClose,
  onSaved,
  embedded = false,
  initialTab
}: {
  settings: AppSettings
  providers: ProviderSnapshot | null
  versions: VersionInfo[]
  appInfo: AppInfo | null
  onClose: () => void
  onSaved: (s: AppSettings) => void
  embedded?: boolean
  initialTab?: Tab
}): JSX.Element {
  const [tab, setTab] = useState<Tab>(initialTab ?? 'alerts')
  const [draft, setDraft] = useState<AppSettings>(settings)
  const [numInput, setNumInput] = useState<NumInput>(() => ({
    waiting: String(settings.alertRules.waitingPermissionMinutes),
    stuck: String(settings.alertRules.stuckMinutes),
    dedupe: String(settings.alertRules.dedupeMinutes),
    max: String(settings.maxConcurrent)
  }))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<Feedback | null>(null)
  const [testingWebhook, setTestingWebhook] = useState(false)
  const [upgrading, setUpgrading] = useState<AgentKind | null>(null)
  const [upgradeOutput, setUpgradeOutput] = useState('')
  const [upgradeError, setUpgradeError] = useState<string | null>(null)
  const [modelMsg, setModelMsg] = useState<Feedback | null>(null)
  const [defaultBusy, setDefaultBusy] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [refreshingProviders, setRefreshingProviders] = useState(false)
  const [editor, setEditor] = useState<{ agent: AgentKind; provider: ProviderInfo | null } | null>(null)
  const [checking, setChecking] = useState(false)
  const [versionMsg, setVersionMsg] = useState<Feedback | null>(null)
  const [revealError, setRevealError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  // 本组件实例当前发起且仍在等待 upgradeAgent 返回的升级 agent
  const activeAgentRef = useRef<AgentKind | null>(null)
  const webhookSeqRef = useRef(0)
  const upgradeOutputRef = useRef<HTMLDivElement | null>(null)
  const themeTouchedRef = useRef(false)
  const prevWorkspacesRef = useRef(settings.workspaces)

  const nodeUnavailable = appInfo !== null && !appInfo.nodeAvailable
  const providerList = providers?.providers ?? []
  const draftPalette = getTheme(draft.theme)
  const busyBlockClose =
    saving ||
    upgrading !== null ||
    defaultBusy !== null ||
    deletingId !== null ||
    refreshingProviders ||
    checking ||
    testingWebhook

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // 主题下拉跟随外部 settings 更新，避免旧 draft 覆盖 TopBar 刚保存但尚未回包的主题；
  // 用户主动选了不同主题时保持 draft，直到双方重新一致（如保存成功回写或手动选回）。
  // 左侧导航增删工作区会独立保存 settings.workspaces；同步到草稿，避免保存设置时用旧列表覆盖
  useEffect(() => {
    const prev = prevWorkspacesRef.current
    if (prev === settings.workspaces) return
    prevWorkspacesRef.current = settings.workspaces
    if (JSON.stringify(prev ?? []) === JSON.stringify(settings.workspaces ?? [])) return
    setDraft((d) => ({ ...d, workspaces: [...(settings.workspaces ?? [])] }))
  }, [settings.workspaces])

  useEffect(() => {
    if (draft.theme === settings.theme) {
      themeTouchedRef.current = false
      return
    }
    if (!themeTouchedRef.current) setDraft((d) => ({ ...d, theme: settings.theme }))
  }, [settings.theme, draft.theme])

  useEffect(
    () =>
      window.panel.onEvent((e) => {
        if (e.type === 'upgrade-output') {
          if (activeAgentRef.current !== e.agent) return
          setUpgradeOutput((s) => (s + e.chunk).slice(-MAX_UPGRADE_OUTPUT))
        }
        if (e.type === 'upgrade-done') {
          if (activeAgentRef.current !== e.agent) return
          // 不在此处清除 upgrading：主进程在发出 upgrade-done 后仍需 checkAll，
          // 只有 upgradeAgent Promise 返回才表示版本列表已刷新完成。
          if (e.ok) setUpgradeError(null)
          else setUpgradeError(e.error ?? '升级失败')
        }
      }),
    []
  )

  useEffect(() => {
    const el = upgradeOutputRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [upgradeOutput, tab])

  useEffect(() => {
    if (embedded) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return
      if (e.key !== 'Escape') return
      if (isImeComposing({ isComposing: e.isComposing, keyCode: e.keyCode })) return
      if (busyBlockClose) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [embedded, busyBlockClose, onClose])

  const setNumField = (key: NumField, value: number): void => {
    setDraft((d) => {
      switch (key) {
        case 'waiting':
          return { ...d, alertRules: { ...d.alertRules, waitingPermissionMinutes: value } }
        case 'stuck':
          return { ...d, alertRules: { ...d.alertRules, stuckMinutes: value } }
        case 'dedupe':
          return { ...d, alertRules: { ...d.alertRules, dedupeMinutes: value } }
        case 'max':
          return { ...d, maxConcurrent: value }
      }
    })
  }

  const setNumInputField = (key: NumField, value: string): void => {
    setNumInput((s) => ({ ...s, [key]: value }))
  }

  const blurNumField = (key: NumField): void => {
    const meta = NUM_FIELD_META[key]
    const parsed = parseClampedInt(numInput[key], meta.min, meta.max)
    if (parsed === null) return
    setNumInputField(key, String(parsed))
    setNumField(key, parsed)
  }

  const updateWebhook = (patch: Partial<AppSettings['webhook']>): void => {
    // 编辑使在途的 webhook 测试结果失效
    webhookSeqRef.current += 1
    setTestingWebhook(false)
    setTestResult(null)
    setDraft((d) => ({ ...d, webhook: { ...d.webhook, ...patch } }))
  }

  const toggleChannel = (type: AlertType, ch: AlertChannel): void =>
    setDraft((d) => ({
      ...d,
      alertRules: {
        ...d.alertRules,
        channels: {
          ...d.alertRules.channels,
          [type]: { ...d.alertRules.channels[type], [ch]: !d.alertRules.channels[type][ch] }
        }
      }
    }))

  const save = async (): Promise<void> => {
    if (busyBlockClose) return
    const webhookUrl = draft.webhook.url.trim()
    if (webhookUrl && !isValidWebhookUrl(webhookUrl)) {
      setSaveError(WEBHOOK_URL_ERROR)
      return
    }
    const normalizedInputs: NumInput = { waiting: '', stuck: '', dedupe: '', max: '' }
    const nums: Record<NumField, number> = { waiting: 0, stuck: 0, dedupe: 0, max: 0 }
    for (const key of NUM_FIELD_KEYS) {
      const meta = NUM_FIELD_META[key]
      const n = parseClampedInt(numInput[key], meta.min, meta.max)
      if (n === null) {
        setSaveError(`请输入有效的数字：${meta.label}`)
        return
      }
      nums[key] = n
      normalizedInputs[key] = String(n)
    }
    const payload: AppSettings = {
      ...draft,
      maxConcurrent: nums.max,
      alertRules: {
        ...draft.alertRules,
        waitingPermissionMinutes: nums.waiting,
        stuckMinutes: nums.stuck,
        dedupeMinutes: nums.dedupe
      },
      webhook: { ...draft.webhook, url: webhookUrl }
    }
    setNumInput(normalizedInputs)
    setDraft(payload)
    setSaveError(null)
    setSaving(true)
    try {
      const saved = await window.panel.saveSettings(payload)
      if (mountedRef.current) onSaved(saved)
    } catch (e) {
      if (mountedRef.current) setSaveError(formatIpcError(e))
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const testWebhook = async (): Promise<void> => {
    if (testingWebhook) return
    const url = draft.webhook.url.trim()
    if (!draft.webhook.type || !url) {
      setTestResult({ ok: false, text: '请先选择类型并填写地址' })
      return
    }
    if (!isValidWebhookUrl(url)) {
      setTestResult({ ok: false, text: WEBHOOK_URL_ERROR })
      return
    }
    const seq = ++webhookSeqRef.current
    const cfg: AppSettings['webhook'] = { ...draft.webhook, url }
    setTestResult(null)
    setTestingWebhook(true)
    try {
      const r = await window.panel.testWebhook(cfg)
      if (!mountedRef.current || webhookSeqRef.current !== seq) return
      setTestResult(
        r.ok ? { ok: true, text: '发送成功' } : { ok: false, text: `发送失败：${r.error ?? '未知错误'}` }
      )
    } catch (e) {
      if (!mountedRef.current || webhookSeqRef.current !== seq) return
      setTestResult({ ok: false, text: `发送失败：${formatIpcError(e)}` })
    } finally {
      if (mountedRef.current && webhookSeqRef.current === seq) setTestingWebhook(false)
    }
  }

  const setDefault = async (agent: AgentKind, providerId: string): Promise<void> => {
    if (defaultBusy !== null || deletingId !== null || refreshingProviders) return
    const provider = providerList.find((p) => p.id === providerId && p.appType === agent)
    const name = provider?.name ?? providerId
    if (!window.confirm(defaultConfirmText(agent, name))) return
    setModelMsg(null)
    setDefaultBusy(`${agent}:${providerId}`)
    try {
      const r = await window.panel.setDefaultProvider(agent, providerId)
      if (!mountedRef.current) return
      setModelMsg(
        r.ok
          ? {
              ok: true,
              text: r.backupDir ? `已设为默认（原配置已备份至 ${r.backupDir}）` : '已设为默认'
            }
          : { ok: false, text: r.error ?? '设为默认失败' }
      )
    } catch (e) {
      if (mountedRef.current) setModelMsg({ ok: false, text: formatIpcError(e) })
    } finally {
      if (mountedRef.current) setDefaultBusy(null)
    }
  }

  const removeProvider = async (agent: AgentKind, p: ProviderInfo): Promise<void> => {
    if (deletingId !== null || defaultBusy !== null || refreshingProviders) return
    let confirmText = `确定删除 ${AGENT_META[agent].shortLabel} 的 Provider「${p.name}」？`
    if (p.isCurrent) confirmText += '\n该 Provider 是当前默认；删除后不会自动修改全局配置文件。'
    if (!window.confirm(confirmText)) return
    setModelMsg(null)
    setDeletingId(p.id)
    try {
      const r = await window.panel.deleteProvider(p.id)
      if (!mountedRef.current) return
      if (r.ok) setModelMsg({ ok: true, text: '已删除' })
      else setModelMsg({ ok: false, text: r.error ?? '删除失败' })
    } catch (e) {
      if (mountedRef.current) setModelMsg({ ok: false, text: formatIpcError(e) })
    } finally {
      if (mountedRef.current) setDeletingId(null)
    }
  }

  const refreshProviders = async (): Promise<void> => {
    if (refreshingProviders || defaultBusy !== null || deletingId !== null) return
    setModelMsg(null)
    setRefreshingProviders(true)
    try {
      // 主进程重载快照并广播 providers-changed，App 收到后更新 providers 属性
      await window.panel.refreshProviders()
    } catch (e) {
      if (mountedRef.current) setModelMsg({ ok: false, text: `刷新失败：${formatIpcError(e)}` })
    } finally {
      if (mountedRef.current) setRefreshingProviders(false)
    }
  }

  const startUpgrade = async (agent: AgentKind): Promise<void> => {
    if (upgrading !== null || checking || nodeUnavailable) return
    const meta = AGENT_META[agent]
    if (!window.confirm(`确定升级 ${meta.label} (${meta.packageName})？\n将执行 npm i -g @latest，仅对新会话生效。`)) return
    activeAgentRef.current = agent
    setVersionMsg(null)
    setUpgradeError(null)
    setUpgradeOutput('')
    setUpgrading(agent)
    try {
      const r = await window.panel.upgradeAgent(agent)
      if (mountedRef.current && activeAgentRef.current === agent) {
        if (r.ok === false) setUpgradeError(r.error ?? '升级失败')
        else setUpgradeError(null)
      }
    } catch (e) {
      if (mountedRef.current && activeAgentRef.current === agent) setUpgradeError(formatIpcError(e))
    } finally {
      activeAgentRef.current = null
      if (mountedRef.current) setUpgrading(null)
    }
  }

  const checkVersions = async (): Promise<void> => {
    if (checking || upgrading !== null || nodeUnavailable) return
    setVersionMsg(null)
    setUpgradeError(null)
    setChecking(true)
    try {
      await window.panel.checkVersions()
    } catch (e) {
      if (mountedRef.current) setVersionMsg({ ok: false, text: `检查失败：${formatIpcError(e)}` })
    } finally {
      if (mountedRef.current) setChecking(false)
    }
  }

  const addWorkspace = async (): Promise<void> => {
    try {
      const dir = await window.panel.pickDirectory()
      if (!dir) return
      setDraft((d) => {
        const list = d.workspaces ?? []
        if (list.includes(dir)) return d
        return { ...d, workspaces: [...list, dir] }
      })
    } catch (e) {
      setSaveError(formatIpcError(e))
    }
  }

  const revealAppData = async (): Promise<void> => {
    if (!appInfo) return
    setRevealError(null)
    try {
      await window.panel.revealPath(appInfo.paths.appData)
    } catch (e) {
      if (mountedRef.current) setRevealError(formatIpcError(e))
    }
  }

  const panel = (
    <>
        <div className="tabs" role="tablist">
          {(
            [
              ['alerts', '告警'],
              ['queue', '队列'],
              ['models', '模型配置'],
              ['versions', '版本管理'],
              ['integrations', '集成状态'],
              ['general', '常规']
            ] as [Tab, string][]
          ).map(([k, label]) => (
            <div
              key={k}
              className={`tab ${tab === k ? 'active' : ''}`}
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
            >
              {label}
            </div>
          ))}
        </div>

        {tab === 'alerts' && (
          <div>
            <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
              <label className="row">
                等待确认超时（分钟）
                <input
                  className="input"
                  type="number"
                  min={WAITING_PERMISSION_MINUTES.min}
                  max={WAITING_PERMISSION_MINUTES.max}
                  style={{ width: 72 }}
                  value={numInput.waiting}
                  onChange={(e) => setNumInputField('waiting', e.target.value)}
                  onBlur={() => blurNumField('waiting')}
                />
              </label>
              <label className="row">
                疑似卡住（分钟）
                <input
                  className="input"
                  type="number"
                  min={STUCK_MINUTES.min}
                  max={STUCK_MINUTES.max}
                  style={{ width: 72 }}
                  value={numInput.stuck}
                  onChange={(e) => setNumInputField('stuck', e.target.value)}
                  onBlur={() => blurNumField('stuck')}
                />
              </label>
              <label className="row">
                去重窗口（分钟）
                <input
                  className="input"
                  type="number"
                  min={DEDUPE_MINUTES.min}
                  max={DEDUPE_MINUTES.max}
                  style={{ width: 72 }}
                  value={numInput.dedupe}
                  onChange={(e) => setNumInputField('dedupe', e.target.value)}
                  onBlur={() => blurNumField('dedupe')}
                />
              </label>
            </div>
            <div className="section-title">事件 × 渠道开关</div>
            <table className="matrix">
              <thead>
                <tr>
                  <th>事件</th>
                  {CHANNELS.map((c) => (
                    <th key={c.key}>{c.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ALERT_TYPES.map((t) => (
                  <tr key={t.key}>
                    <td>{t.label}</td>
                    {CHANNELS.map((c) => (
                      <td key={c.key}>
                        <input
                          type="checkbox"
                          aria-label={`${t.label} - ${c.label}`}
                          checked={draft.alertRules.channels[t.key][c.key]}
                          onChange={() => toggleChannel(t.key, c.key)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="section-title">Webhook</div>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <select
                className="input"
                value={draft.webhook.type ?? ''}
                onChange={(e) => updateWebhook({ type: parseWebhookType(e.target.value) })}
              >
                <option value="">不启用</option>
                <option value="dingtalk">钉钉</option>
                <option value="feishu">飞书</option>
                <option value="wecom">企业微信</option>
              </select>
              <input
                className="input"
                style={{ flex: 1, minWidth: 280 }}
                type="text"
                maxLength={MAX_WEBHOOK_URL_LENGTH}
                spellCheck={false}
                placeholder="机器人 Webhook URL"
                value={draft.webhook.url}
                onChange={(e) => updateWebhook({ url: e.target.value })}
              />
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <input
                className="input"
                style={{ flex: 1 }}
                type="password"
                autoComplete="off"
                maxLength={MAX_WEBHOOK_SECRET_LENGTH}
                placeholder="签名密钥（钉钉/飞书可选）"
                value={draft.webhook.secret}
                onChange={(e) => updateWebhook({ secret: e.target.value })}
              />
              <button className="btn" disabled={testingWebhook} onClick={() => void testWebhook()}>
                {testingWebhook ? '发送中…' : '发送测试'}
              </button>
            </div>
            {testResult && (
              <div
                style={{
                  marginTop: 6,
                  fontSize: 12,
                  color: testResult.ok ? 'var(--success)' : 'var(--danger-text)'
                }}
              >
                {testResult.text}
              </div>
            )}
          </div>
        )}

        {tab === 'queue' && (
          <div>
            <div className="field">
              <label>并发上限（仅限制运行中/待确认的任务，空闲会话不占名额）</label>
              <input
                className="input"
                type="number"
                min={MAX_CONCURRENT.min}
                max={MAX_CONCURRENT.max}
                style={{ width: 100 }}
                value={numInput.max}
                onChange={(e) => setNumInputField('max', e.target.value)}
                onBlur={() => blurNumField('max')}
              />
            </div>
            <div className="dim">保存后立即按新上限调度排队任务。</div>
          </div>
        )}

        {tab === 'models' && (
          <div>
            <div className="row provider-note-row">
              <div className="dim provider-note">
                模型配置保存在面板数据库中；设为默认会同时写入对应 Agent 的全局配置（写前自动备份，保留其它配置）。编辑当前默认的{' '}
                Provider 并保存后，会自动重新写入对应全局配置。
              </div>
              <button
                className="btn"
                disabled={refreshingProviders || defaultBusy !== null || deletingId !== null}
                onClick={() => void refreshProviders()}
              >
                {refreshingProviders ? '刷新中…' : '刷新'}
              </button>
            </div>
            {modelMsg && (
              <div
                className="provider-msg"
                style={{ color: modelMsg.ok ? 'var(--success)' : 'var(--danger-text)' }}
                role={modelMsg.ok ? undefined : 'alert'}
              >
                {modelMsg.text}
              </div>
            )}
            {providers === null ? (
              <div className="dim provider-empty">尚未加载 Provider，请点击刷新</div>
            ) : (
              AGENT_KINDS.map((agent) => {
                const list = providerList.filter((p) => p.appType === agent)
                const meta = AGENT_META[agent]
                const actionsDisabled = deletingId !== null || defaultBusy !== null || refreshingProviders
                return (
                  <div key={agent} className="provider-group">
                    <div className="section-title-row">
                      <span className="section-title">{meta.shortLabel}</span>
                      <button
                        className="btn"
                        disabled={actionsDisabled}
                        onClick={() => setEditor({ agent, provider: null })}
                      >
                        新增
                      </button>
                    </div>
                    {list.length === 0 && <div className="dim">（无可用 provider）</div>}
                    {list.map((p) => {
                      const busyKey = `${agent}:${p.id}`
                      return (
                        <div key={p.id} className="provider-row">
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div>
                              <b>{p.name}</b> {p.isCurrent && <span className="chip">当前默认</span>}
                            </div>
                            <div className="dim" title={p.baseUrl ? `Base URL: ${p.baseUrl}` : undefined}>
                              模型 {p.models.join(', ') || '—'} · 倍率 {p.costMultiplier}
                            </div>
                          </div>
                          <div className="provider-actions">
                            <button
                              className="btn"
                              disabled={p.isCurrent || actionsDisabled}
                              title={p.isCurrent ? '当前默认（编辑并保存后会自动重新应用）' : undefined}
                              onClick={() => void setDefault(agent, p.id)}
                            >
                              {defaultBusy === busyKey ? '处理中…' : '设为默认'}
                            </button>
                            <button
                              className="btn"
                              disabled={actionsDisabled}
                              onClick={() => setEditor({ agent, provider: p })}
                            >
                              编辑
                            </button>
                            <button
                              className="btn danger"
                              disabled={actionsDisabled}
                              onClick={() => void removeProvider(agent, p)}
                            >
                              {deletingId === p.id ? '删除中…' : '删除'}
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )
              })
            )}
            <PricingSection />
            {editor && (
              <ProviderEditor
                key={editor.provider?.id ?? 'new-' + editor.agent}
                agent={editor.agent}
                provider={editor.provider}
                onClose={() => setEditor(null)}
                onSaved={() => {
                  setEditor(null)
                  setModelMsg({ ok: true, text: '已保存' })
                }}
              />
            )}
          </div>
        )}

        {tab === 'versions' && (
          <div>
            <div className="row" style={{ marginBottom: 8 }}>
              <span className="dim">npm registry：{appInfo?.registry ?? '—'}</span>
              <button
                className="btn"
                style={{ marginLeft: 'auto' }}
                disabled={checking || upgrading !== null || nodeUnavailable}
                title={
                  nodeUnavailable
                    ? '未检测到可用的 Node.js / npm'
                    : upgrading !== null
                      ? '正在升级中'
                      : undefined
                }
                onClick={() => void checkVersions()}
              >
                {checking ? '检查中…' : '检查更新'}
              </button>
            </div>
            {nodeUnavailable && (
              <div style={{ color: 'var(--warning-text)', fontSize: 12, marginBottom: 8 }}>
                未检测到可用的 Node.js / npm，无法检查更新或升级。
              </div>
            )}
            {versions.length === 0 && <div className="dim">（暂无版本信息）</div>}
            {versions.map((v) => (
              <div key={v.agent} className="provider-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div>
                    <b>{AGENT_META[v.agent].label}</b>{' '}
                    <span className="dim">{v.packageName}</span>
                  </div>
                  <div className="dim">
                    本地 {v.localVersion ?? '未知'} · 最新 {v.latestVersion ?? '未知'}
                    {v.updateAvailable && <span style={{ color: 'var(--warning-text)' }}> · 有新版本</span>}
                    {v.error && <span style={{ color: 'var(--danger-text)' }}> · 检查失败：{v.error}</span>}
                  </div>
                </div>
                <button
                  className="btn primary"
                  disabled={upgrading !== null || checking || !v.localVersion || nodeUnavailable}
                  title={
                    nodeUnavailable
                      ? '未检测到可用的 Node.js / npm'
                      : !v.localVersion
                        ? '未检测到本地版本'
                        : checking
                          ? '正在检查更新'
                          : upgrading !== null
                            ? '正在升级中'
                            : undefined
                  }
                  onClick={() => void startUpgrade(v.agent)}
                >
                  {upgrading === v.agent ? '升级中…' : '一键升级'}
                </button>
              </div>
            ))}
            {versionMsg && (
              <div style={{ color: versionMsg.ok ? 'var(--success)' : 'var(--danger-text)', marginTop: 6 }}>
                {versionMsg.text}
              </div>
            )}
            {upgradeError && <div style={{ color: 'var(--danger-text)', marginTop: 6 }}>{upgradeError}</div>}
            {upgradeOutput && (
              <div className="pre" ref={upgradeOutputRef} style={{ marginTop: 8 }}>
                {upgradeOutput}
              </div>
            )}
            <div className="dim" style={{ marginTop: 6 }}>
              升级仅对新会话生效，正在运行或空闲的旧会话不受影响。
            </div>
          </div>
        )}

        {tab === 'integrations' && (
          <div>
            <div className="kv">
              <span>Claude 钩子模式</span>
              <span>
                <select
                  className="input"
                  aria-label="Claude 钩子模式"
                  value={draft.claudeHooksMode}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      claudeHooksMode: e.target.value as AppSettings['claudeHooksMode']
                    }))
                  }
                >
                  <option value="flag">独立 --settings 文件（默认）</option>
                  <option value="global">全局 settings.json（保存时自动备份并合并）</option>
                </select>
              </span>
            </div>
            <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>
              flag 模式不改动全局 ~/.claude/settings.json；global 模式在保存或下次启动时写入全局 hooks（会先备份原文件、保留未知键与既有 hooks，需 node 在 PATH）。保存后对新启动的 Claude 会话生效。
              {appInfo && (
                <>
                  {' '}
                  当前生效（启动时读取）：
                  {appInfo.hooksMode === 'global' ? '全局 settings.json' : '独立 --settings 文件'}。
                </>
              )}
            </div>
            <div className="kv">
              <span>钩子接收地址</span>
              <span>{appInfo?.hookUrl ?? '—'}</span>
            </div>
            <div className="kv">
              <span>Codex 通知</span>
              <span>每个会话独立 CODEX_HOME + notify</span>
            </div>
            <div className="kv">
              <span>模型配置</span>
              <span>面板内管理（{providerList.length} 个 Provider）</span>
            </div>
            <div className="kv">
              <span>Node.js</span>
              <span
                style={{
                  color: appInfo ? (appInfo.nodeAvailable ? 'var(--success)' : 'var(--warning-text)') : undefined
                }}
              >
                {appInfo ? (appInfo.nodeAvailable ? '可用' : '未检测到') : '—'}
              </span>
            </div>
            <div className="kv">
              <span>数据目录</span>
              <span>{appInfo?.paths.appData ?? '—'}</span>
            </div>
            {appInfo && !appInfo.nodeAvailable && (
              <div style={{ color: 'var(--warning-text)', fontSize: 12, marginTop: 8 }}>
                未检测到可用的 Node.js / npm：版本检查与一键升级不可用，请确认已安装 Node.js 并加入 PATH。
              </div>
            )}
            <div className="pre" style={{ marginTop: 8 }}>
              {appInfo ? JSON.stringify(appInfo.paths, null, 2) : '—'}
            </div>
            {revealError && (
              <div style={{ color: 'var(--danger-text)', fontSize: 12, marginTop: 6 }}>{revealError}</div>
            )}
            <button className="btn" style={{ marginTop: 8 }} disabled={!appInfo} onClick={() => void revealAppData()}>
              打开数据目录
            </button>
          </div>
        )}

        {tab === 'general' && (
          <div>
            <label className="row">
              <input
                type="checkbox"
                checked={draft.closeToTray}
                onChange={(e) => setDraft((d) => ({ ...d, closeToTray: e.target.checked }))}
              />{' '}
              关闭窗口时最小化到托盘
            </label>
            <label className="row" style={{ marginTop: 8 }}>
              <input
                type="checkbox"
                checked={draft.launchOnStartup}
                onChange={(e) => setDraft((d) => ({ ...d, launchOnStartup: e.target.checked }))}
              />{' '}
              开机自启
            </label>
            <label className="row" style={{ marginTop: 8 }}>
              <input
                type="checkbox"
                checked={draft.soundEnabled}
                onChange={(e) => setDraft((d) => ({ ...d, soundEnabled: e.target.checked }))}
              />{' '}
              提示音总开关
            </label>
            <label className="row" style={{ marginTop: 8 }}>
              主题
              <select
                className="input"
                aria-label="主题"
                value={draft.theme}
                onChange={(e) => {
                  const value = e.target.value
                  if (isThemeId(value)) {
                    themeTouchedRef.current = value !== settings.theme
                    setDraft((d) => ({ ...d, theme: value }))
                  }
                }}
              >
                {THEMES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} · {t.description}
                  </option>
                ))}
              </select>
              <span className="theme-swatches" aria-hidden="true">
                <span className="theme-swatch" style={{ background: draftPalette.colors['--accent'] }} />
                <span className="theme-swatch" style={{ background: draftPalette.colors['--accent-2'] }} />
                <span className="theme-swatch" style={{ background: draftPalette.colors['--bg-panel'] }} />
                <span className="theme-swatch" style={{ background: draftPalette.terminal.background }} />
              </span>
              <span className="dim">{draftPalette.description}</span>
            </label>
            <div className="section-title">工作区</div>
            <div className="dim" style={{ fontSize: 12, marginBottom: 8 }}>
              工作区显示在左侧导航，用作技能与规范文件页的当前工作目录。
            </div>
            {(draft.workspaces ?? []).length === 0 && (
              <div className="dim" style={{ fontSize: 12, marginBottom: 8 }}>
                暂无显式工作区（侧栏回退显示最近使用目录）。
              </div>
            )}
            {(draft.workspaces ?? []).map((w) => (
              <div key={w} className="provider-row workspace-row">
                <span className="workspace-row-path" title={w}>
                  {w}
                </span>
                <button
                  type="button"
                  className="btn sm danger"
                  onClick={() =>
                    setDraft((d) => ({ ...d, workspaces: (d.workspaces ?? []).filter((x) => x !== w) }))
                  }
                >
                  移除
                </button>
              </div>
            ))}
            <button type="button" className="btn" onClick={() => void addWorkspace()}>
              ＋ 添加工作区
            </button>
          </div>
        )}

        {saveError && (
          <div style={{ color: 'var(--danger-text)', fontSize: 12, marginTop: 12 }}>{saveError}</div>
        )}
        <div className="row settings-footer" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
          {!embedded && (
            <button className="btn" disabled={busyBlockClose} onClick={onClose}>
              关闭
            </button>
          )}
          <button className="btn primary" disabled={busyBlockClose} onClick={() => void save()}>
            {saving ? '保存中…' : '保存设置'}
          </button>
        </div>
    </>
  )

  if (embedded) {
    return <div className="settings-embedded">{panel}</div>
  }

  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busyBlockClose) onClose()
      }}
    >
      <div className="modal" style={{ width: 760 }} onMouseDown={(e) => e.stopPropagation()}>
        <h2>设置</h2>
        {panel}
      </div>
    </div>
  )
})
