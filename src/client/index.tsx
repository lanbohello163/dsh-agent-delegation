import * as React from 'react'

/**
 * Browser half of dsh-agent-delegation: two chat pages (Codex and Muse, main
 * panel + sidebar entries) backed by their Host services.
 *
 * The page reads one snapshot stream (SSE) from the Host and sends commands
 * through a small loopback-only POST endpoint. All Codex state lives on the
 * Host; this file only renders it.
 */

const CODEX_BASE = '/plugins/dsh-agent-delegation'
const MUSE_BASE = `${CODEX_BASE}/muse`
const CODEX_PANEL_ID = 'codex-chat'
const MUSE_PANEL_ID = 'muse-chat'
const ACTION_HEADER = { 'content-type': 'application/json', 'x-dsh-agent-delegation': '1' }

type AnyRec = Record<string, any>

interface ChatOption { value: string; label: string }

interface ChatPageConfig {
  id: string
  base: string
  panelId: string
  agentName: string
  backendLabel: string
  storageLabel: string
  startingLabel: string
  welcomeTitle: string
  welcomeBody: string
  suggestions: string[]
  modelHint: string
  approvalOptions: ChatOption[]
  approvalHint: string
  sandboxOptions: ChatOption[] | null
  sandboxHint: string
}

const CODEX_CONFIG: ChatPageConfig = {
  id: 'codex',
  base: CODEX_BASE,
  panelId: CODEX_PANEL_ID,
  agentName: 'Codex',
  backendLabel: 'Codex app-server · 官方协议',
  storageLabel: '会话保存在本机 ~/.codex',
  startingLabel: '正在启动 codex app-server…',
  welcomeTitle: '开始一个 Codex 会话',
  welcomeBody: '直接和本机的 OpenAI Codex 对话：多轮、流式、工具调用可见、越界操作可审批。使用你现有的 Codex 登录，不需要 API Key。',
  suggestions: [
    '帮我看看这个工作区的代码结构，给我一个概览',
    '读取 README，指出可以改进的地方',
    '运行测试，并修复失败的测试',
  ],
  modelHint: '来自本机 Codex 的 model/list，表示你的订阅可用模型。',
  approvalOptions: [
    { value: 'on-request', label: 'on-request · 需要时询问（推荐）' },
    { value: 'untrusted', label: 'untrusted · 严格，多数操作需批准' },
    { value: 'never', label: 'never · 从不询问（危险）' },
  ],
  approvalHint: '审批请求会显示在页面底部，由你选择允许一次、本会话允许或拒绝。',
  sandboxOptions: [
    { value: 'workspace-write', label: 'workspace-write · 仅工作区可写' },
    { value: 'read-only', label: 'read-only · 只读' },
    { value: 'danger-full-access', label: 'danger-full-access · 完全访问（谨慎）' },
  ],
  sandboxHint: '使用 Codex 原生沙箱；越界操作会触发审批请求（除非审批策略为 never）。',
}

const MUSE_CONFIG: ChatPageConfig = {
  id: 'muse',
  base: MUSE_BASE,
  panelId: MUSE_PANEL_ID,
  agentName: 'Muse',
  backendLabel: 'Muse Code · 官方 @muse-code/sdk（MSP）',
  storageLabel: '会话保存在本机 Muse 数据目录',
  startingLabel: '正在启动 muse serve…',
  welcomeTitle: '开始一个 Muse Code 会话',
  welcomeBody: '直接和本机的 Meta Muse Code 对话：多轮、流式、工具调用可见、需要时审批。使用你现有的 Muse Code 登录（muse login），可查看订阅额度并切换模型。',
  suggestions: [
    '帮我看看这个工作区的代码结构，给我一个概览',
    '读取 README，指出可以改进的地方',
    '运行测试，并修复失败的测试',
  ],
  modelHint: '来自本机 Muse Code 的模型目录（listModels），选择你的订阅可用模型。',
  approvalOptions: [
    { value: 'onRequest', label: 'onRequest · 逐项询问（推荐）' },
    { value: 'promptUnmatched', label: 'promptUnmatched · 未匹配规则时询问' },
    { value: 'allowAll', label: 'allowAll · 自动允许（Muse 沙箱仍生效）' },
    { value: 'denyUnmatched', label: 'denyUnmatched · 拒绝未匹配的工具' },
  ],
  approvalHint: 'Muse 的工具审批模式；审批请求会显示在页面底部，由你本人选择。',
  sandboxOptions: null,
  sandboxHint: '',
}

const CHAT_CONFIGS: readonly ChatPageConfig[] = [CODEX_CONFIG, MUSE_CONFIG]

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function postAction(base: string, action: string, extra: AnyRec = {}): Promise<any> {
  const response = await fetch(`${base}/action`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: ACTION_HEADER,
    body: JSON.stringify({ action, ...extra }),
  })
  let payload: any = {}
  try { payload = await response.json() } catch { /* not json */ }
  if (!response.ok || payload?.ok !== true) {
    throw new Error(String(payload?.error ?? `请求失败（HTTP ${response.status}）`))
  }
  return payload
}

function basename(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function formatRelative(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const diff = Date.now() - ms
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
  return new Date(ms).toLocaleDateString()
}

function windowLabel(minutes: number | null | undefined): string {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) return '额度'
  if (minutes === 300) return '5 小时'
  if (minutes === 10080) return '每周'
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`
  if (minutes % 60 === 0) return `${minutes / 60} 小时`
  return `${minutes} 分钟`
}

function resetLabel(resetsAt: number | null | undefined): string {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return ''
  const diff = resetsAt * 1000 - Date.now()
  if (diff <= 0) return '即将重置'
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 60) return `${Math.max(1, minutes)} 分钟后重置`
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  if (hours < 24) return `${hours} 小时${mins > 0 ? ` ${mins} 分` : ''}后重置`
  const days = Math.floor(hours / 24)
  return `${days} 天 ${hours % 24} 小时后重置`
}

function planLabel(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return ''
  return value.charAt(0).toUpperCase() + value.slice(1)
}

function itemText(item: AnyRec): string {
  if (item.type === 'userMessage') {
    const content = Array.isArray(item.content) ? item.content : []
    return content.map((part: AnyRec) => {
      if (part.type === 'text') return String(part.text ?? '')
      if (part.type === 'localImage') return `[图片 ${basename(String(part.path ?? ''))}]`
      if (part.type === 'image') return '[图片]'
      return `[${String(part.type ?? '内容')}]`
    }).join('\n')
  }
  if (item.type === 'agentMessage') return String(item.text ?? '')
  if (item.type === 'plan') return String(item.text ?? '')
  if (item.type === 'reasoning') {
    return [...(Array.isArray(item.summary) ? item.summary : []), ...(Array.isArray(item.content) ? item.content : [])]
      .filter((entry: unknown) => typeof entry === 'string' && entry.length > 0)
      .join('\n')
  }
  return ''
}

function MarkdownLite({ text }: { text: string }): React.ReactElement {
  if (!text) return React.createElement(React.Fragment, null)
  // Preserve plain text and render fenced code blocks in a monospace block.
  const parts = text.split(/```/)
  return React.createElement(React.Fragment, null,
    parts.map((part, index) => {
      if (index % 2 === 1) {
        const lines = part.replace(/^[^\n]*\n/, '')
        return React.createElement('pre', { key: index, className: 'ad-codeblock' }, lines)
      }
      return React.createElement('div', { key: index, className: 'ad-text' }, part)
    }),
  )
}

function Glyph({ size = 16 }: { size?: number }): React.ReactElement {
  return React.createElement('svg', {
    width: size, height: size, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true,
    style: { display: 'block', flex: 'none' },
  },
    React.createElement('path', { d: 'M3.4 5.6 7.7 3l2.9 4.5-2.3 3.4L3.4 5.6Z', fill: 'currentColor', fillOpacity: 0.9 }),
    React.createElement('path', { d: 'm9.6 12.8 2.5-3.5 4.5 2.2-3.1 4.4-3.9-3.1Z', fill: 'currentColor', fillOpacity: 0.55 }),
    React.createElement('path', { d: 'M8.9 8.7 11 9.6', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
  )
}

function SidebarIcon({ size }: { size: number }): React.ReactElement {
  return React.createElement('span', { className: 'ad-sidebar-glyph' }, React.createElement(Glyph, { size: size - 4 }))
}

function IconPlus(): React.ReactElement {
  return React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
    React.createElement('path', { d: 'M8 2.5v11M2.5 8h11', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }))
}

function IconGear(): React.ReactElement {
  return React.createElement('svg', { width: 15, height: 15, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true },
    React.createElement('circle', { cx: 10, cy: 10, r: 2.6, stroke: 'currentColor', strokeWidth: 1.5 }),
    React.createElement('path', { d: 'M10 2.2v2M10 15.8v2M2.2 10h2M15.8 10h2M4.5 4.5l1.4 1.4M14.1 14.1l1.4 1.4M15.5 4.5l-1.4 1.4M5.9 14.1l-1.4 1.4', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }))
}

function IconStop(): React.ReactElement {
  return React.createElement('svg', { width: 13, height: 13, viewBox: '0 0 16 16', 'aria-hidden': true },
    React.createElement('rect', { x: 3, y: 3, width: 10, height: 10, rx: 2, fill: 'currentColor' }))
}

function IconSend(): React.ReactElement {
  return React.createElement('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
    React.createElement('path', { d: 'M8 13V3M8 3 3.8 7.2M8 3l4.2 4.2', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }))
}

function IconRefresh(): React.ReactElement {
  return React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
    React.createElement('path', { d: 'M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }))
}

const CSS = `
.ad-page { display: flex; height: 100%; min-height: 0; width: 100%; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.55; overflow: hidden; }
.ad-page * { box-sizing: border-box; }
.ad-page button, .ad-page select, .ad-page textarea, .ad-page input { font: inherit; color: inherit; }
.ad-side { width: 238px; flex: 0 0 238px; display: flex; flex-direction: column; min-height: 0; background: var(--dsw-alias-bg-layer-1); border-right: 1px solid var(--dsw-alias-border-l1); }
.ad-side-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 14px 12px 10px 14px; }
.ad-brand { display: flex; align-items: center; gap: 7px; font-weight: 600; font-size: 14px; letter-spacing: .01em; color: var(--dsw-alias-label-primary); }
.ad-brand-mark { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 7px; color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
.ad-new { display: inline-flex; align-items: center; gap: 4px; padding: 5px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); cursor: pointer; font-size: 12px; white-space: nowrap; }
.ad-new:hover:not(:disabled) { border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-overlay); }
.ad-new-wrap { position: relative; flex: none; }
.ad-new-menu { position: absolute; top: calc(100% + 6px); right: 0; z-index: 40; min-width: 188px; max-height: min(60vh, 340px); overflow-y: auto; padding: 5px; display: flex; flex-direction: column; gap: 2px; background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; box-shadow: 0 12px 30px color-mix(in srgb, #000 24%, transparent); }
.ad-new-menu button { display: flex; align-items: center; gap: 6px; text-align: left; padding: 7px 9px; border: 0; border-radius: 7px; background: transparent; color: var(--dsw-alias-label-primary); cursor: pointer; font-size: 12px; white-space: nowrap; }
.ad-new-menu button:hover { background: var(--dsw-alias-bg-layer-2); }
.ad-new-menu .ad-menu-key { color: var(--dsw-alias-label-secondary); font-size: 10px; margin-left: auto; }
.ad-provider-switch { display: flex; align-items: center; gap: 7px; padding: 0 12px 8px; min-width: 0; }
.ad-provider-label { flex: none; font-size: 10px; letter-spacing: .06em; text-transform: uppercase; color: var(--dsw-alias-label-secondary); }
.ad-provider-select { flex: 1; min-width: 0; width: 100%; height: 30px; padding: 0 24px 0 9px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 550; appearance: auto; }
.ad-provider-select:hover { border-color: var(--dsw-alias-border-l2); }
.ad-provider-select:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.ad-provider-badge { flex: none; padding: 1px 6px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 5px; color: var(--dsw-alias-label-secondary); font-size: 10.5px; }
.ad-mobile-only { display: none !important; }
.ad-page button:disabled { opacity: .45; cursor: not-allowed; }
.ad-side-work { margin: 0 12px 8px; padding: 7px 9px; border-radius: 8px; background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: 11px; display: flex; align-items: center; gap: 6px; min-width: 0; }
.ad-side-work span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ad-thread-list { flex: 1; min-height: 0; overflow-y: auto; padding: 2px 8px 8px; display: flex; flex-direction: column; gap: 2px; }
.ad-thread { display: flex; flex-direction: column; align-items: stretch; gap: 2px; width: 100%; text-align: left; padding: 8px 9px; border: 0; border-radius: 9px; background: transparent; color: var(--dsw-alias-label-primary); cursor: pointer; }
.ad-thread:hover { background: var(--dsw-alias-bg-layer-2); }
.ad-thread.is-active { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, var(--dsw-alias-bg-layer-1)); box-shadow: inset 2px 0 0 var(--dsw-alias-brand-primary); }
.ad-thread-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.ad-thread-title { font-size: 12.5px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ad-thread-time { flex: none; font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.ad-thread-preview { font-size: 11px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ad-side-empty { padding: 10px 8px; color: var(--dsw-alias-label-secondary); font-size: 11.5px; }
.ad-side-foot { padding: 9px 14px 12px; border-top: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: 10.5px; display: flex; flex-direction: column; gap: 3px; }
.ad-main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; position: relative; }
.ad-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 11px 18px; border-bottom: 1px solid var(--dsw-alias-border-l1); flex-wrap: wrap; }
.ad-titlewrap { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ad-title { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 340px; }
.ad-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); flex: none; }
.ad-dot.is-ok { background: var(--dsw-alias-state-success-primary); }
.ad-dot.is-busy { background: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, transparent); }
.ad-dot.is-err { background: var(--dsw-alias-state-error-primary); }
.ad-top-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ad-select { max-width: 190px; height: 29px; padding: 0 24px 0 9px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; appearance: auto; }
.ad-select:focus-visible, .ad-btn:focus-visible, .ad-new:focus-visible, .ad-thread:focus-visible, .ad-textarea:focus-visible, .ad-input:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.ad-btn { display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 29px; padding: 0 9px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); cursor: pointer; font-size: 12px; white-space: nowrap; }
.ad-btn:hover:not(:disabled) { border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-overlay); }
.ad-btn-primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-base); font-weight: 600; }
.ad-btn-primary:hover:not(:disabled) { filter: brightness(1.06); background: var(--dsw-alias-brand-primary); }
.ad-btn-danger { color: var(--dsw-alias-state-error-primary); }
.ad-quota { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; padding: 7px 18px; border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.ad-quota-account { display: inline-flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-primary); font-weight: 500; }
.ad-quota-plan { padding: 1px 6px; border-radius: 5px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); font-weight: 500; font-size: 10.5px; }
.ad-quota-meter { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.ad-quota-track { width: 66px; height: 5px; border-radius: 999px; background: var(--dsw-alias-border-l1); overflow: hidden; }
.ad-quota-fill { display: block; height: 100%; border-radius: inherit; background: var(--dsw-alias-brand-primary); }
.ad-quota-fill.is-warn { background: var(--dsw-alias-state-warn-primary); }
.ad-quota-fill.is-high { background: var(--dsw-alias-state-error-primary); }
.ad-quota-reset { color: var(--dsw-alias-label-secondary); opacity: .85; }
.ad-quota-note { font-size: 11px; }
.ad-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 22px 18px 16px; scrollbar-gutter: stable; }
.ad-inner { max-width: 900px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
.ad-welcome { margin: 42px auto 0; max-width: 560px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 12px; }
.ad-welcome-mark { width: 46px; height: 46px; border-radius: 14px; display: flex; align-items: center; justify-content: center; color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 13%, transparent); }
.ad-welcome h2 { margin: 0; font-size: 19px; font-weight: 650; }
.ad-welcome p { margin: 0; font-size: 12.5px; color: var(--dsw-alias-label-secondary); }
.ad-suggestions { display: flex; flex-wrap: wrap; justify-content: center; gap: 7px; margin-top: 6px; }
.ad-suggestion { padding: 6px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 11.5px; }
.ad-suggestion:hover { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l2); }
.ad-turn { display: flex; flex-direction: column; gap: 9px; }
.ad-user { align-self: flex-end; max-width: 82%; padding: 9px 13px; border-radius: 14px 14px 4px 14px; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-1)); }
.ad-user .ad-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.ad-agent { align-self: stretch; display: flex; flex-direction: column; gap: 8px; }
.ad-agent-commentary { color: var(--dsw-alias-label-secondary); font-size: 12px; padding-left: 2px; }
.ad-role { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--dsw-alias-label-secondary); font-weight: 500; margin-bottom: 3px; }
.ad-text { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; }
.ad-codeblock { margin: 8px 0; padding: 10px 12px; border-radius: 9px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); overflow-x: auto; font-family: ui-monospace, SFMono-Regular, Consolas, "Cascadia Mono", monospace; font-size: 12px; line-height: 1.5; white-space: pre; }
.ad-reasoning { border: 1px solid var(--dsw-alias-border-l1); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); padding: 6px 10px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.ad-reasoning summary { cursor: pointer; user-select: none; }
.ad-reasoning-body { white-space: pre-wrap; overflow-wrap: anywhere; padding: 6px 0 2px; color: var(--dsw-alias-label-secondary); }
.ad-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
.ad-card-head { display: flex; align-items: center; gap: 7px; padding: 7px 10px; background: var(--dsw-alias-bg-layer-2); font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.ad-card-head strong { color: var(--dsw-alias-label-primary); font-weight: 550; }
.ad-card-tag { margin-left: auto; font-size: 10.5px; padding: 1px 6px; border-radius: 5px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); }
.ad-card-tag.is-ok { color: var(--dsw-alias-state-success-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 40%, transparent); }
.ad-card-tag.is-err { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent); }
.ad-card-body { padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.ad-cmd { font-family: ui-monospace, SFMono-Regular, Consolas, "Cascadia Mono", monospace; font-size: 11.5px; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--dsw-alias-label-primary); }
.ad-cwd { font-size: 10.5px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.ad-output { margin: 0; max-height: 260px; overflow: auto; padding: 7px 8px; border-radius: 7px; background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l1); font-family: ui-monospace, SFMono-Regular, Consolas, "Cascadia Mono", monospace; font-size: 11.5px; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); }
.ad-file { display: flex; align-items: baseline; gap: 7px; font-size: 12px; }
.ad-file-kind { font-size: 10px; color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 4px; padding: 0 4px; }
.ad-diff { margin: 0; max-height: 240px; overflow: auto; padding: 7px 8px; border-radius: 7px; background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l1); font-family: ui-monospace, SFMono-Regular, Consolas, "Cascadia Mono", monospace; font-size: 11px; white-space: pre; color: var(--dsw-alias-label-secondary); }
.ad-turn-error { padding: 8px 10px; border-radius: 9px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); color: var(--dsw-alias-state-error-primary); font-size: 12px; white-space: pre-wrap; }
.ad-plan { margin: 0 auto 10px; max-width: 900px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); padding: 8px 11px; font-size: 12px; }
.ad-plan summary { cursor: pointer; color: var(--dsw-alias-label-secondary); user-select: none; }
.ad-plan-list { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-direction: column; gap: 3px; }
.ad-plan-list li { display: flex; align-items: baseline; gap: 6px; }
.ad-plan-step.is-completed { color: var(--dsw-alias-label-secondary); text-decoration: line-through; }
.ad-plan-step.is-inProgress { color: var(--dsw-alias-label-primary); font-weight: 500; }
.ad-dock { flex: none; padding: 0 18px 12px; }
.ad-dock-inner { max-width: 900px; margin: 0 auto; display: flex; flex-direction: column; gap: 8px; }
.ad-banner { display: flex; align-items: flex-start; gap: 8px; padding: 8px 11px; border-radius: 9px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); font-size: 12px; color: var(--dsw-alias-label-secondary); }
.ad-banner.is-error { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); color: var(--dsw-alias-state-error-primary); }
.ad-banner.is-warn { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); color: var(--dsw-alias-label-primary); }
.ad-banner > span { flex: 1; overflow-wrap: anywhere; white-space: pre-wrap; }
.ad-banner button { border: 0; background: transparent; color: inherit; cursor: pointer; padding: 0 2px; opacity: .7; }
.ad-approval { border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 50%, transparent); border-radius: 11px; background: var(--dsw-alias-bg-layer-2); padding: 10px 12px; display: flex; flex-direction: column; gap: 7px; box-shadow: 0 4px 18px color-mix(in srgb, #000 10%, transparent); }
.ad-approval-head { display: flex; align-items: center; gap: 7px; font-weight: 600; font-size: 12.5px; }
.ad-approval-reason { color: var(--dsw-alias-label-secondary); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
.ad-approval-choices { display: flex; gap: 6px; flex-wrap: wrap; }
.ad-composer { border: 1px solid var(--dsw-alias-border-l2); border-radius: 13px; background: var(--dsw-alias-bg-layer-1); padding: 9px 10px 7px; box-shadow: 0 2px 10px color-mix(in srgb, #000 7%, transparent); }
.ad-composer:focus-within { border-color: var(--dsw-alias-brand-primary); }
.ad-textarea { display: block; width: 100%; min-height: 44px; max-height: 220px; resize: vertical; border: 0; outline: none !important; background: transparent; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.55; padding: 2px 3px; }
.ad-textarea::placeholder { color: var(--dsw-alias-label-secondary); opacity: .8; }
.ad-composer-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding-top: 5px; flex-wrap: wrap; }
.ad-composer-meta { display: flex; align-items: center; gap: 9px; color: var(--dsw-alias-label-secondary); font-size: 10.5px; flex-wrap: wrap; }
.ad-composer-actions { display: flex; align-items: center; gap: 6px; }
.ad-modal-backdrop { position: absolute; inset: 0; background: color-mix(in srgb, #000 35%, transparent); display: flex; align-items: center; justify-content: center; padding: 22px; z-index: 20; }
.ad-modal { width: min(540px, 100%); max-height: 100%; overflow-y: auto; background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l2); border-radius: 14px; box-shadow: 0 20px 60px color-mix(in srgb, #000 35%, transparent); padding: 16px 18px; }
.ad-modal h3 { margin: 0 0 2px; font-size: 15px; }
.ad-modal-sub { margin: 0 0 12px; color: var(--dsw-alias-label-secondary); font-size: 11.5px; }
.ad-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 11px; }
.ad-field label { font-size: 12px; font-weight: 550; color: var(--dsw-alias-label-primary); }
.ad-field-hint { font-size: 10.5px; color: var(--dsw-alias-label-secondary); line-height: 1.45; }
.ad-field-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.ad-input { width: 100%; height: 32px; padding: 0 9px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 12px; }
.ad-modal-actions { display: flex; justify-content: flex-end; gap: 7px; margin-top: 14px; }
.ad-spinner { width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--dsw-alias-border-l1); border-top-color: var(--dsw-alias-brand-primary); animation: ad-spin .8s linear infinite; display: inline-block; flex: none; }
@keyframes ad-spin { to { transform: rotate(360deg); } }
.ad-typing { display: inline-flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
@media (max-width: 760px) {
  .ad-side { display: none; }
  .ad-mobile-only { display: inline-flex !important; }
  select.ad-mobile-only { display: inline-block !important; }
  .ad-top { padding: 9px 12px; }
  .ad-quota { padding: 6px 12px; gap: 10px; }
  .ad-scroll { padding: 16px 12px 10px; }
  .ad-dock { padding: 0 12px 10px; }
  .ad-field-row { grid-template-columns: 1fr; }
  .ad-title { max-width: 180px; }
  .ad-select { max-width: 140px; }
}
`

function QuotaBar({ snapshot, fallbackName }: { snapshot: AnyRec; fallbackName: string }): React.ReactElement {
  const account = snapshot.account
  const rate = snapshot.rateLimits
  const plan = planLabel(account?.planType ?? rate?.planType)
  const windows: Array<{ key: string; label: string; percent: number; resetsAt?: number | null }> = []
  if (rate && typeof rate === 'object') {
    for (const key of ['primary', 'secondary'] as const) {
      const window = rate[key]
      if (window && typeof window.usedPercent === 'number') {
        windows.push({ key, label: windowLabel(window.windowDurationMins), percent: window.usedPercent, resetsAt: window.resetsAt ?? null })
      }
    }
  }
  return React.createElement('div', { className: 'ad-quota' },
    React.createElement('span', { className: 'ad-quota-account', title: account?.email ?? undefined },
      React.createElement('span', { className: 'ad-dot ' + (snapshot.ready ? 'is-ok' : snapshot.phase === 'error' ? 'is-err' : '') }),
      account?.type === 'chatgpt' ? 'ChatGPT'
        : account?.type === 'apiKey' ? 'OpenAI API Key'
          : account?.type === 'muse' ? 'Muse'
            : account?.type ?? fallbackName,
      account?.email ? React.createElement('span', { style: { opacity: .75, fontWeight: 400 } }, `· ${account.email}`) : null,
    ),
    plan ? React.createElement('span', { className: 'ad-quota-plan' }, plan) : null,
    snapshot.rateLimitError
      ? React.createElement('span', { className: 'ad-quota-note' }, `订阅额度不可用：${snapshot.rateLimitError}`)
      : windows.length > 0
        ? windows.map(window => {
            const percent = Math.max(0, Math.min(100, window.percent))
            const cls = window.percent >= 85 ? 'is-high' : window.percent >= 60 ? 'is-warn' : ''
            const reset = resetLabel(window.resetsAt)
            return React.createElement('span', { key: window.key, className: 'ad-quota-meter', title: `${window.label}额度已用 ${window.percent}%` },
              React.createElement('span', null, window.label),
              React.createElement('span', { className: 'ad-quota-track' },
                React.createElement('span', { className: `ad-quota-fill ${cls}`, style: { width: `${percent}%` } }),
              ),
              React.createElement('span', null, `${window.percent}%`),
              reset ? React.createElement('span', { className: 'ad-quota-reset' }, `· ${reset}`) : null,
            )
          })
        : React.createElement('span', { className: 'ad-quota-note' },
            snapshot.phase === 'starting' || snapshot.phase === 'idle' ? '正在读取订阅额度…' : account?.type === 'apiKey' ? 'API Key 账号无订阅额度条' : '暂无额度信息'),
    rate?.credits && rate.credits.hasCredits === true && rate.credits.unlimited !== true && typeof rate.credits.balance === 'string'
      ? React.createElement('span', { className: 'ad-quota-note' }, `Credit 余额 ${rate.credits.balance}`)
      : null,
    snapshot.tokenUsage
      ? React.createElement('span', { className: 'ad-quota-note', style: { marginLeft: 'auto' } },
          `上下文 ${Number(snapshot.tokenUsage.lastTokens ?? snapshot.tokenUsage.totalTokens ?? 0).toLocaleString()}${snapshot.tokenUsage.contextWindow ? ` / ${Number(snapshot.tokenUsage.contextWindow).toLocaleString()}` : ''}`)
      : null,
  )
}

function ReasoningView({ item }: { item: AnyRec }): React.ReactElement | null {
  const summary = Array.isArray(item.summary) ? item.summary.filter((entry: unknown) => typeof entry === 'string' && entry.length > 0) : []
  const content = Array.isArray(item.content) ? item.content.filter((entry: unknown) => typeof entry === 'string' && entry.length > 0) : []
  const text = [...summary, ...content].join('\n\n')
  if (text.length === 0) return null
  return React.createElement('details', { className: 'ad-reasoning' },
    React.createElement('summary', null, `思考过程 · ${text.length.toLocaleString()} 字`),
    React.createElement('div', { className: 'ad-reasoning-body' }, text),
  )
}

function CommandView({ item }: { item: AnyRec }): React.ReactElement {
  const status = String(item.status ?? 'inProgress')
  const label = status === 'inProgress' ? '运行中' : status === 'completed' ? '已完成' : status === 'failed' ? '失败' : status === 'declined' ? '已拒绝' : status === 'cancelled' ? '已取消' : status
  const cls = status === 'completed' ? 'is-ok' : status === 'failed' || status === 'declined' ? 'is-err' : ''
  const output = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : ''
  const command = String(item.command ?? '')
  return React.createElement('div', { className: 'ad-card' },
    React.createElement('div', { className: 'ad-card-head' },
      React.createElement('span', null, '⚡'),
      React.createElement('strong', null, '命令'),
      React.createElement('span', { className: `ad-card-tag ${cls}` }, label + (item.exitCode !== null && item.exitCode !== undefined ? ` · exit ${item.exitCode}` : '')),
    ),
    React.createElement('div', { className: 'ad-card-body' },
      React.createElement('div', { className: 'ad-cmd' }, command || '（无命令文本）'),
      item.cwd ? React.createElement('div', { className: 'ad-cwd' }, String(item.cwd)) : null,
      output.length > 0
        ? React.createElement('details', { open: status === 'inProgress' || status === 'failed' },
            React.createElement('summary', { style: { cursor: 'pointer', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } }, `输出（${output.length.toLocaleString()} 字符）`),
            React.createElement('pre', { className: 'ad-output' }, output),
          )
        : null,
    ),
  )
}

function FileChangeView({ item }: { item: AnyRec }): React.ReactElement {
  const changes = Array.isArray(item.changes) ? item.changes : []
  const status = String(item.status ?? '')
  const cls = status === 'completed' ? 'is-ok' : status === 'failed' || status === 'declined' ? 'is-err' : ''
  return React.createElement('div', { className: 'ad-card' },
    React.createElement('div', { className: 'ad-card-head' },
      React.createElement('span', null, '✎'),
      React.createElement('strong', null, '文件改动'),
      React.createElement('span', { className: `ad-card-tag ${cls}` }, status || 'inProgress'),
    ),
    React.createElement('div', { className: 'ad-card-body' },
      changes.map((change: AnyRec, index: number) => React.createElement('details', { key: `${change.path}-${index}`, className: 'ad-reasoning', open: changes.length <= 3 },
        React.createElement('summary', null,
          React.createElement('span', { className: 'ad-file' },
            React.createElement('span', { className: 'ad-file-kind' }, String(change.kind ?? 'update')),
            React.createElement('span', { className: 'ad-cmd' }, String(change.path ?? '')),
          ),
        ),
        typeof change.diff === 'string' && change.diff.length > 0 ? React.createElement('pre', { className: 'ad-diff' }, change.diff) : null,
      )),
    ),
  )
}

function ToolGeneric({ item }: { item: AnyRec }): React.ReactElement {
  const type = String(item.type ?? 'item')
  const title = type === 'museEvent' ? `Muse · ${String(item.kind ?? '事件')}`
    : type === 'mcpToolCall' ? `MCP · ${String(item.server ?? '')} / ${String(item.tool ?? '')}`
    : type === 'dynamicToolCall' ? `工具 · ${String(item.tool ?? '')}`
      : type === 'webSearch' ? '网页搜索'
        : type === 'collabAgentToolCall' ? `协作 Agent · ${String(item.tool ?? '')}`
          : type === 'contextCompaction' ? '上下文压缩'
            : type === 'enteredReviewMode' ? '进入审查模式'
              : type === 'exitedReviewMode' ? '退出审查模式'
                : type === 'imageView' ? '查看图片'
                  : type === 'functionCallOutput' ? `函数输出 · ${String(item.name ?? '')}`
                    : type
  const status = typeof item.status === 'string' ? item.status : ''
  const detail = typeof item.error === 'string' ? item.error
    : item.error && typeof item.error === 'object' && typeof item.error.message === 'string' ? item.error.message
      : typeof item.text === 'string' && item.text.length > 0 ? item.text
      : typeof item.result === 'string' ? item.result
        : item.result ? JSON.stringify(item.result)
          : type === 'webSearch' ? JSON.stringify(item).slice(0, 1200)
            : ''
  return React.createElement('div', { className: 'ad-card' },
    React.createElement('div', { className: 'ad-card-head' },
      React.createElement('strong', null, title),
      status ? React.createElement('span', { className: 'ad-card-tag' }, status) : null,
    ),
    detail ? React.createElement('div', { className: 'ad-card-body' }, React.createElement('pre', { className: 'ad-output' }, detail)) : null,
  )
}

function ItemView({ item, agentName }: { item: AnyRec; agentName: string }): React.ReactElement | null {
  switch (item.type) {
    case 'userMessage': {
      const text = itemText(item)
      return React.createElement('div', { className: 'ad-user' }, React.createElement('div', { className: 'ad-text' }, text || '（空消息）'))
    }
    case 'agentMessage': {
      const text = String(item.text ?? '')
      const commentary = item.phase === 'commentary'
      return React.createElement('div', { className: 'ad-agent' },
        commentary
          ? React.createElement('div', { className: 'ad-agent-commentary' },
              React.createElement('div', { className: 'ad-role' }, `${agentName} · 过程`),
              text ? React.createElement(MarkdownLite, { text }) : React.createElement('span', { className: 'ad-typing' }, '正在思考…'),
            )
          : React.createElement(React.Fragment, null,
              React.createElement('div', { className: 'ad-role' }, agentName),
              text ? React.createElement(MarkdownLite, { text }) : React.createElement('span', { className: 'ad-typing' }, React.createElement('span', { className: 'ad-spinner' }), '正在生成…'),
            ),
      )
    }
    case 'reasoning': return React.createElement(ReasoningView, { item })
    case 'commandExecution': return React.createElement(CommandView, { item })
    case 'fileChange': return React.createElement(FileChangeView, { item })
    case 'plan': {
      const text = itemText(item)
      return text ? React.createElement('div', { className: 'ad-card' }, React.createElement('div', { className: 'ad-card-body' }, React.createElement('div', { className: 'ad-text' }, text))) : null
    }
    case 'hookPrompt': return null
    default: {
      if (['mcpToolCall', 'dynamicToolCall', 'webSearch', 'collabAgentToolCall', 'contextCompaction', 'enteredReviewMode', 'exitedReviewMode', 'functionCallOutput', 'subAgentActivity', 'imageView', 'museEvent'].includes(String(item.type))) {
        return React.createElement(ToolGeneric, { item })
      }
      return React.createElement(ToolGeneric, { item })
    }
  }
}

function TurnView({ turn, index, agentName }: { turn: AnyRec; index: number; agentName: string }): React.ReactElement {
  const items = Array.isArray(turn.items) ? turn.items : []
  return React.createElement('div', { className: 'ad-turn', 'data-turn': turn.id },
    items.map((item: AnyRec, itemIndex: number) => React.createElement(ItemView, { key: String(item.id ?? `${turn.id}-${itemIndex}`), item, agentName })),
    turn.status === 'inProgress' && items.length === 0
      ? React.createElement('div', { className: 'ad-typing' }, React.createElement('span', { className: 'ad-spinner' }), `${agentName} 正在开始…`)
      : null,
    turn.error
      ? React.createElement('div', { className: 'ad-turn-error' }, `回合失败：${turn.error}`)
      : null,
    turn.status === 'interrupted'
      ? React.createElement('div', { className: 'ad-role' }, '回合已停止')
      : null,
  )
}

function ApprovalCard({ approval, busy, onChoose }: { approval: AnyRec; busy: boolean; onChoose: (id: string, choiceId: string) => void }): React.ReactElement {
  return React.createElement('div', { className: 'ad-approval' },
    React.createElement('div', { className: 'ad-approval-head' },
      React.createElement('span', { style: { color: 'var(--dsw-alias-state-warn-primary)' } }, '⚠'),
      approval.title,
    ),
    approval.reason ? React.createElement('div', { className: 'ad-approval-reason' }, approval.reason) : null,
    approval.command ? React.createElement('div', { className: 'ad-cmd' }, approval.command) : null,
    approval.cwd ? React.createElement('div', { className: 'ad-cwd' }, approval.cwd) : null,
    approval.grantRoot ? React.createElement('div', { className: 'ad-cwd' }, `授权目录：${approval.grantRoot}`) : null,
    React.createElement('div', { className: 'ad-approval-choices' },
      (approval.choices ?? []).map((choice: AnyRec) => React.createElement('button', {
        key: choice.id,
        type: 'button',
        className: 'ad-btn' + (choice.id === 'accept' ? ' ad-btn-primary' : choice.id === 'decline' || choice.id === 'cancel' ? ' ad-btn-danger' : ''),
        disabled: busy,
        onClick: () => onChoose(String(approval.id), String(choice.id)),
      }, choice.label)),
    ),
  )
}

function SettingsModal({ snapshot, config, onClose, onSave, saving, error }: {
  snapshot: AnyRec
  config: ChatPageConfig
  onClose: () => void
  onSave: (settings: AnyRec) => void
  saving: boolean
  error: string
}): React.ReactElement {
  const [form, setForm] = React.useState<AnyRec>(() => ({ ...snapshot.settings }))
  const models = Array.isArray(snapshot.models) ? snapshot.models : []
  const selectedModel = models.find((model: AnyRec) => model.id === form.model)
  const efforts = selectedModel?.efforts ?? []
  const set = (key: string, value: unknown): void => setForm((current: AnyRec) => ({ ...current, [key]: value }))
  const closeOnBackdrop = (event: React.MouseEvent): void => {
    if (event.target === event.currentTarget && !saving) onClose()
  }
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])
  return React.createElement('div', { className: 'ad-modal-backdrop', onMouseDown: closeOnBackdrop },
      React.createElement('div', { className: 'ad-modal', role: 'dialog', 'aria-modal': true, 'aria-label': `${config.agentName} 设置` },
      React.createElement('h3', null, `${config.agentName} 设置`),
      React.createElement('p', { className: 'ad-modal-sub' }, '更改立即保存；模型、推理强度、审批策略和沙箱从下一回合起生效。工作区在新建会话时选择。'),
      React.createElement('div', { className: 'ad-field-row' },
        React.createElement('div', { className: 'ad-field' },
          React.createElement('label', { htmlFor: 'ad-model' }, '模型'),
          React.createElement('select', {
            id: 'ad-model', className: 'ad-select', style: { maxWidth: 'none', width: '100%' }, value: String(form.model ?? ''),
            onChange: (event: React.ChangeEvent<HTMLSelectElement>) => {
              const id = event.target.value
              const model = models.find((entry: AnyRec) => entry.id === id)
              const allowed = (model?.efforts ?? []).map((entry: AnyRec) => entry.value)
              const effort = allowed.includes(form.effort) ? form.effort : (allowed.includes(model?.defaultEffort) ? model.defaultEffort : (allowed[0] ?? ''))
              setForm((current: AnyRec) => ({ ...current, model: id, effort }))
            },
          }, models.map((model: AnyRec) => React.createElement('option', { key: model.id, value: model.id }, model.displayName || model.id))),
          React.createElement('div', { className: 'ad-field-hint' }, config.modelHint),
        ),
        React.createElement('div', { className: 'ad-field' },
          React.createElement('label', { htmlFor: 'ad-effort' }, '推理强度'),
          React.createElement('select', {
            id: 'ad-effort', className: 'ad-select', style: { maxWidth: 'none', width: '100%' }, value: String(form.effort ?? ''),
            onChange: (event: React.ChangeEvent<HTMLSelectElement>) => set('effort', event.target.value),
          }, efforts.map((effort: AnyRec) => React.createElement('option', { key: effort.value, value: effort.value }, effort.label || effort.value))),
          React.createElement('div', { className: 'ad-field-hint' }, '模型支持的 reasoning effort 列表。'),
        ),
      ),
      React.createElement('div', { className: 'ad-field-row', style: config.sandboxOptions === null ? { gridTemplateColumns: '1fr' } : undefined },
        React.createElement('div', { className: 'ad-field' },
          React.createElement('label', { htmlFor: 'ad-approval' }, config.agentName === 'Muse' ? '审批模式' : '审批策略'),
          React.createElement('select', {
            id: 'ad-approval', className: 'ad-select', style: { maxWidth: 'none', width: '100%' }, value: String(form.approvalPolicy ?? config.approvalOptions[0]?.value ?? ''),
            onChange: (event: React.ChangeEvent<HTMLSelectElement>) => set('approvalPolicy', event.target.value),
          }, config.approvalOptions.map(option => React.createElement('option', { key: option.value, value: option.value }, option.label))),
          React.createElement('div', { className: 'ad-field-hint' }, config.approvalHint),
        ),
        config.sandboxOptions === null
          ? null
          : React.createElement('div', { className: 'ad-field' },
              React.createElement('label', { htmlFor: 'ad-sandbox' }, '沙箱'),
              React.createElement('select', {
                id: 'ad-sandbox', className: 'ad-select', style: { maxWidth: 'none', width: '100%' }, value: String(form.sandbox ?? 'workspace-write'),
                onChange: (event: React.ChangeEvent<HTMLSelectElement>) => set('sandbox', event.target.value),
              }, config.sandboxOptions.map(option => React.createElement('option', { key: option.value, value: option.value }, option.label))),
              React.createElement('div', { className: 'ad-field-hint' }, config.sandboxHint),
            ),
      ),
      error ? React.createElement('div', { className: 'ad-banner is-error' }, React.createElement('span', null, error)) : null,
      React.createElement('div', { className: 'ad-modal-actions' },
        React.createElement('button', { type: 'button', className: 'ad-btn', onClick: onClose, disabled: saving }, '取消'),
        React.createElement('button', {
          type: 'button', className: 'ad-btn ad-btn-primary', disabled: saving,
          onClick: () => onSave(form),
        }, saving ? '保存中…' : '保存并应用'),
      ),
    ),
  )
}

function NewSessionModal({ config, providerChoices, initialAgent, initialWorkspace, busy, error, onClose, onConfirm }: {
  config: ChatPageConfig
  providerChoices?: Array<{ id: string; label: string }>
  initialAgent: string
  initialWorkspace: string
  busy: boolean
  error: string
  onClose: () => void
  onConfirm: (agent: string, workspace: string) => void
}): React.ReactElement {
  const [agent, setAgent] = React.useState(initialAgent)
  const [workspace, setWorkspace] = React.useState(initialWorkspace)
  const closeOnBackdrop = (event: React.MouseEvent): void => {
    if (event.target === event.currentTarget && !busy) onClose()
  }
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, busy])
  const choices = providerChoices ?? [{ id: config.id, label: config.agentName }]
  const currentWorkspace = String(workspace)
  const chosenAgent = choices.find(choice => choice.id === agent) ?? choices[0]!
  return React.createElement('div', { className: 'ad-modal-backdrop', onMouseDown: closeOnBackdrop },
    React.createElement('div', { className: 'ad-modal', role: 'dialog', 'aria-modal': true, 'aria-label': '新建会话' },
      React.createElement('h3', null, '新建会话'),
      React.createElement('p', { className: 'ad-modal-sub' }, '选择 Agent 和工作区。会话会在该工作区里开始；保存后这个 Agent 会记住它，下次新建会默认带出。'),
      choices.length > 1
        ? React.createElement('div', { className: 'ad-field' },
            React.createElement('label', { htmlFor: 'ad-new-agent' }, 'Agent'),
            React.createElement('select', {
              id: 'ad-new-agent', className: 'ad-select', style: { maxWidth: 'none', width: '100%' }, value: chosenAgent.id,
              onChange: (event: React.ChangeEvent<HTMLSelectElement>) => {
                const next = event.target.value
                setAgent(next)
                // Switching to another agent starts from that agent's remembered/default workspace.
                if (next !== config.id) setWorkspace('')
                else if (workspace === '') setWorkspace(initialWorkspace)
              },
            }, choices.map(choice => React.createElement('option', { key: choice.id, value: choice.id }, choice.label))),
          )
        : null,
      React.createElement('div', { className: 'ad-field' },
        React.createElement('label', { htmlFor: 'ad-new-workspace' }, '工作区目录'),
        React.createElement('input', {
          id: 'ad-new-workspace', className: 'ad-input', value: currentWorkspace, spellCheck: false,
          placeholder: chosenAgent.id === config.id ? String(initialWorkspace) : '留空 = 该 Agent 上次的工作区 / 默认工作区',
          onChange: (event: React.ChangeEvent<HTMLInputElement>) => setWorkspace(event.target.value),
        }),
        React.createElement('div', { className: 'ad-field-hint' },
          chosenAgent.id === config.id
            ? '绝对路径。留空或保持不变 = 使用当前工作区；填别的目录 = 在该目录开始新会话。'
            : '绝对路径。留空 = 使用该 Agent 上次保存的工作区（没有则用默认工作区）。',
        ),
      ),
      error ? React.createElement('div', { className: 'ad-banner is-error' }, React.createElement('span', null, error)) : null,
      React.createElement('div', { className: 'ad-modal-actions' },
        React.createElement('button', { type: 'button', className: 'ad-btn', onClick: onClose, disabled: busy }, '取消'),
        React.createElement('button', {
          type: 'button', className: 'ad-btn ad-btn-primary', disabled: busy,
          onClick: () => onConfirm(chosenAgent.id, currentWorkspace.trim()),
        }, busy ? '创建中…' : '开始会话'),
      ),
    ),
  )
}

interface ChatPageProps {
  config: ChatPageConfig
  providerChoices?: Array<{ id: string; label: string }>
  brandLabel?: string
  onSwitchProvider?: (id: string) => void
  onSwitchProviderNew?: (id: string, workspace?: string) => void
  pendingNew?: { id: number; workspace?: string } | null
  onPendingNewDone?: () => void
}

function ChatPage({ config, providerChoices, brandLabel, onSwitchProvider, onSwitchProviderNew, pendingNew, onPendingNewDone }: ChatPageProps): React.ReactElement {
  const [snapshot, setSnapshot] = React.useState<AnyRec | null>(null)
  const [draft, setDraft] = React.useState('')
  const [pending, setPending] = React.useState('')
  const [actionError, setActionError] = React.useState('')
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [settingsError, setSettingsError] = React.useState('')
  const [settingsSaving, setSettingsSaving] = React.useState(false)
  const [dismissedWarning, setDismissedWarning] = React.useState('')
  const [approvalBusy, setApprovalBusy] = React.useState('')
  const [connectionError, setConnectionError] = React.useState('')
  const [newMenuOpen, setNewMenuOpen] = React.useState(false)
  const [newDialog, setNewDialog] = React.useState<{ agent: string; workspace: string } | null>(null)
  const [newDialogBusy, setNewDialogBusy] = React.useState(false)
  const [newDialogError, setNewDialogError] = React.useState('')
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const stickToBottom = React.useRef(true)
  const textareaRef = React.useRef<HTMLTextAreaElement>(null)
  const handledPendingNewRef = React.useRef<number | undefined>(undefined)
  const brand = brandLabel ?? config.agentName

  const applySnapshot = React.useCallback((value: AnyRec | null | undefined) => {
    if (value !== null && typeof value === 'object') {
      setSnapshot(value)
      setConnectionError('')
    }
  }, [])

  React.useEffect(() => {
    let source: EventSource | undefined
    let cancelled = false
    fetch(`${config.base}/state`, { credentials: 'same-origin', cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error(`状态请求失败（HTTP ${response.status}）`)
        return response.json()
      })
      .then((payload: AnyRec) => { if (!cancelled) applySnapshot(payload?.snapshot) })
      .catch((error: unknown) => { if (!cancelled) setConnectionError(errorText(error)) })
    try {
      source = new EventSource(`${config.base}/events`)
      source.onmessage = (event: MessageEvent) => {
        try { applySnapshot(JSON.parse(String(event.data))) } catch { /* ignore malformed frame */ }
      }
    } catch { /* EventSource unavailable: initial GET still renders */ }
    return () => {
      cancelled = true
      source?.close()
    }
  }, [applySnapshot])

  const snapshotValue = snapshot ?? {}
  const turns: AnyRec[] = Array.isArray(snapshotValue.turns) ? snapshotValue.turns : []
  const approvals: AnyRec[] = Array.isArray(snapshotValue.approvals) ? snapshotValue.approvals : []
  const models: AnyRec[] = Array.isArray(snapshotValue.models) ? snapshotValue.models : []
  const threads: AnyRec[] = Array.isArray(snapshotValue.threads) ? snapshotValue.threads : []
  const busy = snapshotValue.busy === true
  const ready = snapshotValue.ready === true
  const warnings: string[] = Array.isArray(snapshotValue.warnings) ? snapshotValue.warnings : []
  const lastWarning = warnings.length > 0 ? warnings[warnings.length - 1] : ''
  const selectedModel = models.find((model: AnyRec) => model.id === snapshotValue.settings?.model)
  const efforts: AnyRec[] = selectedModel?.efforts ?? []

  React.useEffect(() => {
    const element = scrollRef.current
    if (element !== null && stickToBottom.current) element.scrollTop = element.scrollHeight
  }, [snapshot])

  const act = React.useCallback(async (name: string, extra: AnyRec = {}, pendingKey = name): Promise<boolean> => {
    setPending(pendingKey)
    setActionError('')
    try {
      const payload = await postAction(config.base, name, extra)
      if (payload?.snapshot) applySnapshot(payload.snapshot)
      return true
    } catch (error) {
      setActionError(errorText(error))
      return false
    } finally {
      setPending('')
    }
  }, [applySnapshot])

  React.useEffect(() => {
    if (!newMenuOpen) return
    const close = (event: MouseEvent): void => {
      const target = event.target as HTMLElement | null
      if (target?.closest('.ad-new-wrap') === null || target?.closest('.ad-new-wrap') === undefined) setNewMenuOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [newMenuOpen])

  React.useEffect(() => {
    if (pendingNew === null || pendingNew === undefined) return
    if (handledPendingNewRef.current === pendingNew.id) return
    if (snapshot === null || snapshot.ready !== true || snapshot.busy === true) return
    handledPendingNewRef.current = pendingNew.id
    void (async () => {
      let ok = true
      if (pendingNew.workspace !== undefined && pendingNew.workspace.length > 0) {
        ok = await act('saveSettings', { settings: { workspace: pendingNew.workspace } }, 'newSession')
      }
      if (ok) await act('newThread', {}, 'newSession')
      onPendingNewDone?.()
    })()
  }, [pendingNew, snapshot, act, onPendingNewDone])

  const send = React.useCallback(async (): Promise<void> => {
    const text = draft.trim()
    if (text.length === 0 || busy || pending !== '') return
    stickToBottom.current = true
    const ok = await act('send', { text })
    if (ok) setDraft('')
  }, [act, busy, draft, pending])

  const onComposerKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void send()
    }
  }

  const answerApproval = async (id: string, choiceId: string): Promise<void> => {
    setApprovalBusy(id)
    try {
      await act('approval', { id, choiceId }, `approval:${id}`)
    } finally {
      setApprovalBusy('')
    }
  }

  const openSettings = (): void => {
    setSettingsError('')
    setSettingsOpen(true)
  }

  const saveSettingsSafe = async (form: AnyRec): Promise<void> => {
    setSettingsSaving(true)
    setSettingsError('')
    try {
      const payload = await postAction(config.base, 'saveSettings', {
        settings: {
          model: form.model,
          effort: form.effort,
          approvalPolicy: form.approvalPolicy,
          sandbox: form.sandbox,
        },
      })
      if (payload?.snapshot) applySnapshot(payload.snapshot)
      setSettingsOpen(false)
    } catch (error) {
      setSettingsError(errorText(error))
    } finally {
      setSettingsSaving(false)
    }
  }

  const changeModel = async (id: string): Promise<void> => {
    const model = models.find((entry: AnyRec) => entry.id === id)
    const allowed = (model?.efforts ?? []).map((entry: AnyRec) => entry.value)
    const currentEffort = String(snapshotValue.settings?.effort ?? '')
    const defaultEffort = model?.defaultEffort
    const effort = allowed.includes(currentEffort) ? currentEffort
      : allowed.includes(defaultEffort) ? defaultEffort : (allowed[0] ?? '')
    await act('saveSettings', { settings: { model: id, effort } }, 'settings')
  }

  const changeEffort = async (effort: string): Promise<void> => {
    await act('saveSettings', { settings: { effort } }, 'settings')
  }

  const openNewDialog = (agentId: string): void => {
    setNewMenuOpen(false)
    setNewDialogError('')
    setNewDialog({
      agent: agentId,
      workspace: agentId === config.id ? String(snapshotValue.settings?.workspace ?? '') : '',
    })
  }

  const confirmNewDialog = async (agentId: string, workspace: string): Promise<void> => {
    if (agentId !== config.id) {
      setNewDialog(null)
      onSwitchProviderNew?.(agentId, workspace.length > 0 ? workspace : undefined)
      return
    }
    setNewDialogBusy(true)
    setNewDialogError('')
    try {
      const currentWorkspace = String(snapshotValue.settings?.workspace ?? '')
      if (workspace.length > 0 && workspace !== currentWorkspace) {
        const saved = await postAction(config.base, 'saveSettings', { settings: { workspace } })
        if (saved?.snapshot) applySnapshot(saved.snapshot)
      }
      const created = await postAction(config.base, 'newThread')
      if (created?.snapshot) applySnapshot(created.snapshot)
      setNewDialog(null)
    } catch (error) {
      setNewDialogError(errorText(error))
    } finally {
      setNewDialogBusy(false)
    }
  }

  const threadTitle = snapshotValue.thread?.name || snapshotValue.thread?.preview || '新对话'
  const dotClass = snapshotValue.phase === 'error' ? 'is-err' : busy ? 'is-busy' : ready ? 'is-ok' : ''
  const spinner = pending !== '' || snapshotValue.phase === 'starting' || snapshotValue.phase === 'idle'
  const isZh = typeof navigator === 'undefined' || !/^en/i.test(navigator.language || '')

  const rootProps: AnyRec = { className: 'ad-page' }

  return React.createElement(React.Fragment, null,
    React.createElement('style', null, CSS),
    React.createElement('div', rootProps,
      React.createElement('aside', { className: 'ad-side' },
        React.createElement('div', { className: 'ad-side-head' },
          React.createElement('span', { className: 'ad-brand' },
            React.createElement('span', { className: 'ad-brand-mark' }, React.createElement(Glyph, { size: 16 })),
            brand,
          ),
          React.createElement('div', { className: 'ad-new-wrap' },
            React.createElement('button', {
              type: 'button', className: 'ad-new', disabled: busy || pending !== '',
              onClick: () => {
                if (providerChoices !== undefined && providerChoices.length > 0) setNewMenuOpen(open => !open)
                else openNewDialog(config.id)
              },
              title: providerChoices !== undefined && providerChoices.length > 0 ? '新建会话' : `新建 ${config.agentName} 对话`,
              ...(providerChoices !== undefined && providerChoices.length > 0
                ? { 'aria-haspopup': 'menu', 'aria-expanded': newMenuOpen }
                : {}),
            }, React.createElement(IconPlus), '新对话'),
            providerChoices !== undefined && providerChoices.length > 0 && newMenuOpen
              ? React.createElement('div', { className: 'ad-new-menu', role: 'menu', 'aria-label': '新建会话' },
                  providerChoices.map(choice => React.createElement('button', {
                    key: choice.id, type: 'button', role: 'menuitem',
                    onClick: () => {
                      setNewMenuOpen(false)
                      openNewDialog(choice.id)
                    },
                  }, `与 ${choice.label} 新对话`, React.createElement('span', { className: 'ad-menu-key' }, config.id === choice.id ? '当前' : '新建'))),
                )
              : null,
          ),
        ),
        providerChoices !== undefined && providerChoices.length > 1
          ? React.createElement('div', { className: 'ad-provider-switch' },
              React.createElement('span', { className: 'ad-provider-label' }, 'Agent'),
              React.createElement('select', {
                className: 'ad-provider-select',
                'aria-label': '切换 Agent',
                title: '切换 Agent（后续接入的 Agent 也会出现在这个下拉里）',
                value: config.id,
                onChange: (event: React.ChangeEvent<HTMLSelectElement>) => {
                  const next = event.target.value
                  if (next !== config.id) onSwitchProvider?.(next)
                },
              }, providerChoices.map(choice => React.createElement('option', { key: choice.id, value: choice.id }, choice.label))),
            )
          : null,
        React.createElement('div', { className: 'ad-side-work', title: snapshotValue.settings?.workspace },
          React.createElement('span', null, '📁'),
          React.createElement('span', null, basename(String(snapshotValue.settings?.workspace ?? '')) || '工作区'),
        ),
        React.createElement('div', { className: 'ad-thread-list' },
          threads.length === 0
            ? React.createElement('div', { className: 'ad-side-empty' }, `还没有这个工作区的 ${config.agentName} 对话。发送第一条消息即可开始。`)
            : threads.map((thread: AnyRec) => React.createElement('button', {
                key: thread.id, type: 'button',
                className: 'ad-thread' + (thread.id === snapshotValue.activeThreadId ? ' is-active' : ''),
                disabled: busy || pending !== '',
                onClick: () => { void act('selectThread', { threadId: thread.id }) },
                title: thread.name || thread.preview || thread.id,
              },
                React.createElement('div', { className: 'ad-thread-top' },
                  React.createElement('span', { className: 'ad-thread-title' }, thread.name || thread.preview || '未命名对话'),
                  React.createElement('span', { className: 'ad-thread-time' }, formatRelative(thread.updatedAt)),
                ),
                thread.name && thread.preview
                  ? React.createElement('span', { className: 'ad-thread-preview' }, thread.preview)
                  : null,
              )),
        ),
        React.createElement('div', { className: 'ad-side-foot' },
          React.createElement('span', null, config.backendLabel),
          React.createElement('span', null, config.storageLabel),
        ),
      ),
      React.createElement('main', { className: 'ad-main' },
        React.createElement('div', { className: 'ad-top' },
          React.createElement('div', { className: 'ad-titlewrap' },
            React.createElement('span', { className: 'ad-title', title: threadTitle }, threadTitle),
            React.createElement('span', { className: 'ad-dot ' + dotClass, title: snapshotValue.error || snapshotValue.phase }),
            providerChoices !== undefined && providerChoices.length > 0
              ? React.createElement('span', { className: 'ad-provider-badge' }, config.agentName)
              : null,
            busy ? React.createElement('span', { className: 'ad-typing', style: { fontSize: '11px' } }, React.createElement('span', { className: 'ad-spinner' }), '运行中') : null,
          ),
          React.createElement('div', { className: 'ad-top-controls' },
            providerChoices !== undefined && providerChoices.length > 1
              ? React.createElement('select', {
                  className: 'ad-select ad-mobile-only', style: { maxWidth: '120px' }, value: config.id,
                  'aria-label': '选择 Agent', title: '选择 Agent',
                  onChange: (event: React.ChangeEvent<HTMLSelectElement>) => {
                    const next = event.target.value
                    if (next !== config.id) onSwitchProvider?.(next)
                  },
                }, providerChoices.map(choice => React.createElement('option', { key: choice.id, value: choice.id }, choice.label)))
              : null,
            threads.length > 0
              ? React.createElement('select', {
                  className: 'ad-select ad-mobile-only', style: { maxWidth: '140px' }, value: String(snapshotValue.activeThreadId ?? ''),
                  'aria-label': '切换对话', title: `切换 ${config.agentName} 对话`,
                  onChange: (event: React.ChangeEvent<HTMLSelectElement>) => {
                    const threadId = event.target.value
                    if (threadId.length > 0) void act('selectThread', { threadId })
                  },
                },
                  snapshotValue.activeThreadId === null ? React.createElement('option', { value: '' }, '新对话') : null,
                  threads.map((thread: AnyRec) => React.createElement('option', { key: thread.id, value: thread.id }, thread.name || thread.preview || '未命名对话')),
                )
              : null,
            React.createElement('button', {
              type: 'button', className: 'ad-btn ad-mobile-only', title: '新建会话', disabled: busy || pending !== '',
              onClick: () => openNewDialog(config.id),
            }, React.createElement(IconPlus), '新对话'),
            models.length > 0
              ? React.createElement('select', {
                  className: 'ad-select', value: String(snapshotValue.settings?.model ?? ''), 'aria-label': `${config.agentName} 模型`,
                  title: selectedModel?.description || `选择 ${config.agentName} 模型`,
                  onChange: (event: React.ChangeEvent<HTMLSelectElement>) => { void changeModel(event.target.value) },
                }, models.map((model: AnyRec) => React.createElement('option', { key: model.id, value: model.id }, model.displayName || model.id)))
              : null,
            efforts.length > 0
              ? React.createElement('select', {
                  className: 'ad-select', style: { maxWidth: '132px' }, value: String(snapshotValue.settings?.effort ?? ''), 'aria-label': '推理强度',
                  title: '推理强度（reasoning effort）',
                  onChange: (event: React.ChangeEvent<HTMLSelectElement>) => { void changeEffort(event.target.value) },
                }, efforts.map((effort: AnyRec) => React.createElement('option', { key: effort.value, value: effort.value }, effort.label || effort.value)))
              : null,
            React.createElement('button', {
              type: 'button', className: 'ad-btn', title: '刷新额度、模型和对话列表', disabled: pending !== '',
              onClick: () => { void act('refresh') },
            }, React.createElement(IconRefresh), '刷新'),
            React.createElement('button', {
              type: 'button', className: 'ad-btn', title: '配置模型、工作区、审批策略、沙箱', onClick: openSettings,
            }, React.createElement(IconGear), '设置'),
          ),
        ),
        snapshot !== null ? React.createElement(QuotaBar, { snapshot: snapshotValue, fallbackName: config.agentName }) : null,
        React.createElement('div', {
          className: 'ad-scroll', ref: scrollRef,
          onScroll: (event: React.UIEvent<HTMLDivElement>) => {
            const element = event.currentTarget
            stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
          },
        },
          snapshot === null
            ? connectionError
              ? React.createElement('div', { className: 'ad-welcome' },
                  React.createElement('h2', null, `无法连接到 ${config.agentName} 页面服务`),
                  React.createElement('p', null, connectionError),
                  React.createElement('p', { style: { fontSize: '11.5px' } }, '页面可能尚未完成认证，或插件刚重载。刷新页面后重试；若仍失败请查看 DSH 日志。'),
                  React.createElement('button', { type: 'button', className: 'ad-btn ad-btn-primary', onClick: () => window.location.reload() }, '重新加载'),
                )
              : React.createElement('div', { className: 'ad-welcome' }, React.createElement('span', { className: 'ad-spinner' }), React.createElement('p', null, `正在连接 ${config.agentName}…`))
            : turns.length === 0
              ? React.createElement('div', { className: 'ad-welcome' },
                  React.createElement('div', { className: 'ad-welcome-mark' }, React.createElement(Glyph, { size: 26 })),
                  React.createElement('h2', null, config.welcomeTitle),
                  React.createElement('p', null, config.welcomeBody),
                  React.createElement('p', { style: { fontSize: '11.5px' } },
                    ready
                      ? `当前模型 ${selectedModel?.displayName ?? snapshotValue.settings?.model ?? '默认'} · 工作区 ${snapshotValue.settings?.workspace ?? ''}`
                      : snapshotValue.phase === 'error' ? `连接失败：${snapshotValue.error ?? '未知错误'}` : config.startingLabel,
                  ),
                  React.createElement('div', { className: 'ad-suggestions' },
                    config.suggestions.map(suggestion => React.createElement('button', {
                      key: suggestion, type: 'button', className: 'ad-suggestion', disabled: !ready || busy,
                      onClick: () => { setDraft(suggestion); textareaRef.current?.focus() },
                    }, suggestion)),
                  ),
                )
              : React.createElement('div', { className: 'ad-inner' },
                  turns.map((turn: AnyRec, index: number) => React.createElement(TurnView, { key: turn.id ?? index, turn, index, agentName: config.agentName })),
                ),
        ),
        React.createElement('div', { className: 'ad-dock' },
          React.createElement('div', { className: 'ad-dock-inner' },
            snapshotValue.plan && Array.isArray(snapshotValue.plan.steps) && snapshotValue.plan.steps.length > 0
              ? React.createElement('details', { className: 'ad-plan', open: true },
                  React.createElement('summary', null,
                    `计划 · ${snapshotValue.plan.steps.filter((step: AnyRec) => step.status === 'completed').length}/${snapshotValue.plan.steps.length} 已完成`,
                    snapshotValue.plan.explanation ? ` — ${snapshotValue.plan.explanation}` : '',
                  ),
                  React.createElement('ul', { className: 'ad-plan-list' },
                    snapshotValue.plan.steps.map((step: AnyRec, index: number) => React.createElement('li', { key: index, className: `ad-plan-step is-${step.status}` },
                      React.createElement('span', null, step.status === 'completed' ? '✅' : step.status === 'inProgress' ? '🔄' : '⬜'),
                      React.createElement('span', null, step.step),
                    )),
                  ),
                )
              : null,
            snapshotValue.error
              ? React.createElement('div', { className: 'ad-banner is-error' },
                  React.createElement('span', null, snapshotValue.error),
                  React.createElement('button', { type: 'button', title: '重新连接', onClick: () => { void act('refresh') } }, '重试'),
                )
              : null,
            actionError
              ? React.createElement('div', { className: 'ad-banner is-error' },
                  React.createElement('span', null, actionError),
                  React.createElement('button', { type: 'button', 'aria-label': '关闭错误', onClick: () => setActionError('') }, '×'),
                )
              : null,
            lastWarning && lastWarning !== dismissedWarning
              ? React.createElement('div', { className: 'ad-banner is-warn' },
                  React.createElement('span', null, lastWarning),
                  React.createElement('button', { type: 'button', 'aria-label': '关闭提示', onClick: () => setDismissedWarning(lastWarning) }, '×'),
                )
              : null,
            approvals.map((approval: AnyRec) => React.createElement(ApprovalCard, {
              key: String(approval.id), approval, busy: approvalBusy === String(approval.id) || pending !== '',
              onChoose: (id: string, choiceId: string) => { void answerApproval(id, choiceId) },
            })),
            React.createElement('div', { className: 'ad-composer' },
              React.createElement('textarea', {
                className: 'ad-textarea', ref: textareaRef,
                placeholder: busy ? `${config.agentName} 正在回复…（可用下方按钮停止）` : (isZh ? `给 ${config.agentName} 发消息…（Enter 发送，Shift+Enter 换行）` : `Message ${config.agentName}… (Enter to send, Shift+Enter for newline)`),
                value: draft,
                rows: 2,
                onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setDraft(event.target.value),
                onKeyDown: onComposerKeyDown,
              }),
              React.createElement('div', { className: 'ad-composer-foot' },
                React.createElement('div', { className: 'ad-composer-meta' },
                  spinner ? React.createElement('span', { className: 'ad-spinner' }) : null,
                  React.createElement('span', null,
                    busy ? `${config.agentName} 正在运行` : ready ? '就绪' : snapshotValue.phase === 'error' ? '未连接' : '连接中…',
                  ),
                  snapshotValue.tokenUsage
                    ? React.createElement('span', null,
                        `累计 token 输入 ${Number(snapshotValue.tokenUsage.inputTokens ?? 0).toLocaleString()} · 输出 ${Number(snapshotValue.tokenUsage.outputTokens ?? 0).toLocaleString()}`)
                    : null,
                  React.createElement('span', null, 'Ctrl+Enter 也可发送'),
                ),
                React.createElement('div', { className: 'ad-composer-actions' },
                  busy
                    ? React.createElement('button', {
                        type: 'button', className: 'ad-btn ad-btn-danger', disabled: pending !== '',
                        onClick: () => { void act('interrupt') },
                      }, React.createElement(IconStop), '停止')
                    : null,
                  React.createElement('button', {
                    type: 'button', className: 'ad-btn ad-btn-primary',
                    disabled: draft.trim().length === 0 || busy || pending !== '' || !ready,
                    onClick: () => { void send() },
                  }, React.createElement(IconSend), '发送'),
                ),
              ),
            ),
          ),
        ),
        settingsOpen
          ? React.createElement(SettingsModal, {
              snapshot: snapshotValue,
              config,
              onClose: () => { if (!settingsSaving) setSettingsOpen(false) },
              onSave: (form: AnyRec) => { void saveSettingsSafe(form) },
              saving: settingsSaving,
              error: settingsError,
            })
          : null,
        newDialog !== null
          ? React.createElement(NewSessionModal, {
              config,
              providerChoices,
              initialAgent: newDialog.agent,
              initialWorkspace: newDialog.workspace,
              busy: newDialogBusy,
              error: newDialogError,
              onClose: () => { if (!newDialogBusy) setNewDialog(null) },
              onConfirm: (agentId: string, workspace: string) => { void confirmNewDialog(agentId, workspace) },
            })
          : null,
      ),
    ),
  )
}

function CodexChatPage(): React.ReactElement {
  return React.createElement(ChatPage, { config: CODEX_CONFIG })
}

function MuseChatPage(): React.ReactElement {
  return React.createElement(ChatPage, { config: MUSE_CONFIG })
}

const AGENT_PANEL_ID = 'agent-chat'

function AgentsPage(): React.ReactElement {
  const ids = CHAT_CONFIGS.map(config => config.id)
  const [providerId, setProviderId] = React.useState<string>(() => {
    try {
      const saved = localStorage.getItem('dsh-agent-delegation.provider')
      return saved !== null && ids.includes(saved) ? saved : ids[0]!
    } catch {
      return ids[0]!
    }
  })
  const [pendingNew, setPendingNew] = React.useState<{ id: number; workspace?: string } | null>(null)
  const pendingSeq = React.useRef(0)
  const config = CHAT_CONFIGS.find(entry => entry.id === providerId) ?? CHAT_CONFIGS[0]!
  const remember = (id: string): void => {
    try { localStorage.setItem('dsh-agent-delegation.provider', id) } catch { /* storage unavailable */ }
  }
  const switchProvider = (id: string): void => {
    if (!ids.includes(id) || id === providerId) return
    remember(id)
    setProviderId(id)
  }
  const switchProviderNew = (id: string, workspace?: string): void => {
    if (!ids.includes(id)) return
    remember(id)
    setProviderId(id)
    pendingSeq.current += 1
    setPendingNew({
      id: pendingSeq.current,
      ...(workspace === undefined || workspace.length === 0 ? {} : { workspace }),
    })
  }
  return React.createElement(ChatPage, {
    key: providerId,
    config,
    brandLabel: 'Agent 会话',
    providerChoices: CHAT_CONFIGS.map(entry => ({ id: entry.id, label: entry.agentName })),
    onSwitchProvider: switchProvider,
    onSwitchProviderNew: switchProviderNew,
    pendingNew,
    onPendingNewDone: () => setPendingNew(null),
  })
}

function apply(ctx: AnyRec): void {
  ctx.slots.inject('main', function* () {
    yield ctx.slots.register({ name: 'main', key: AGENT_PANEL_ID }, AgentsPage)
  })
  ctx.slots.inject('sidebar.panellist', function* () {
    yield ctx.slots.register({
      name: 'sidebar.panellist',
      id: AGENT_PANEL_ID,
      order: -10,
      label: () => 'Agent 会话',
    }, SidebarIcon)
  })
}

export { apply }
export const inject = ['slots']
export { AgentsPage, CodexChatPage, MuseChatPage }

declare global {
  interface Window {
    __ModuleLoader__?: {
      load: (entry: { id: string; factory: (require: (id: string) => any) => unknown }) => void
    }
  }
}
