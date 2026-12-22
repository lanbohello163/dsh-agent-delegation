import Schema from '@deepseek-ai/schemastery'

export const CODEX_SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'] as const
export type CodexSandboxMode = (typeof CODEX_SANDBOX_MODES)[number]
export const MUSE_APPROVAL_MODES = ['allowAll', 'promptUnmatched', 'onRequest', 'denyUnmatched'] as const
export type MuseApprovalMode = (typeof MUSE_APPROVAL_MODES)[number]

export interface Config {
  /** Register the codex_delegate tool. */
  codexEnabled: boolean
  /** Codex executable/script; empty = find `codex` on PATH. */
  codexCommand: string
  /** Optional `--model` passed to Codex; empty = Codex native default. */
  codexModel: string
  /** Codex sandbox mode for `codex exec --sandbox`. */
  codexSandbox: CodexSandboxMode
  /** Register the muse_delegate tool. */
  museEnabled: boolean
  /** Muse CLI executable; empty = find `muse` on PATH through the official SDK. */
  museCommand: string
  /** Muse Code session approval mode (Muse's own sandbox stays on by default). */
  museApprovalMode: MuseApprovalMode
  /** Cooperative timeout for one delegation in seconds; 0 = no plugin-imposed timeout. */
  timeoutSec: number
  /** Truncate tool-visible results beyond this many characters. */
  maxResultChars: number
}

export const Config: Schema<Config> = Schema.object({
  codexEnabled: Schema.boolean().default(true).description('Expose the codex_delegate tool (OpenAI Codex CLI must be installed and logged in).'),
  codexCommand: Schema.string().default('').description('Path to the codex executable. Empty = resolve `codex` on PATH.'),
  codexModel: Schema.string().default('').description('Optional Codex model override. Empty = use Codex native default.'),
  codexSandbox: Schema.union([...CODEX_SANDBOX_MODES]).default('workspace-write').description('Codex sandbox mode passed to codex exec --sandbox.'),
  museEnabled: Schema.boolean().default(true).description('Expose the muse_delegate tool (Meta Muse Code CLI must be installed and logged in).'),
  museCommand: Schema.string().default('').description('Path to the muse executable. Empty = use the SDK PATH discovery.'),
  museApprovalMode: Schema.union([...MUSE_APPROVAL_MODES]).default('allowAll').description('Muse Code tool-approval mode for the delegated session. allowAll = no per-tool prompts (Muse host sandbox still applies); denyUnmatched = only policy-matched tools.'),
  timeoutSec: Schema.number().min(0).max(86_400).default(1_800).description('Cooperative timeout for one external-agent call in seconds (0 = no plugin timeout).'),
  maxResultChars: Schema.number().min(500).max(200_000).default(12_000).description('Maximum characters of the external agent final answer returned to the model.'),
})

export const DEFAULT_CONFIG: Config = {
  codexEnabled: true,
  codexCommand: '',
  codexModel: '',
  codexSandbox: 'workspace-write',
  museEnabled: true,
  museCommand: '',
  museApprovalMode: 'allowAll',
  timeoutSec: 1_800,
  maxResultChars: 12_000,
}
