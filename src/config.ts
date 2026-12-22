import Schema from '@deepseek-ai/schemastery'

export const CODEX_SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'] as const
export type CodexSandboxMode = (typeof CODEX_SANDBOX_MODES)[number]
export const MUSE_APPROVAL_MODES = ['allowAll', 'promptUnmatched', 'onRequest', 'denyUnmatched'] as const
export type MuseApprovalMode = (typeof MUSE_APPROVAL_MODES)[number]
export const CODEX_APPROVAL_POLICIES = ['on-request', 'untrusted', 'never'] as const
export type CodexApprovalPolicy = (typeof CODEX_APPROVAL_POLICIES)[number]

export interface Config {
  /** Register the codex_delegate tool and the Codex chat page. */
  codexEnabled: boolean
  /** Codex executable/script; empty = find `codex` on PATH. */
  codexCommand: string
  /** Default model for the Codex chat page (and optional `--model` for codex_delegate); empty = Codex default. */
  codexModel: string
  /** Codex sandbox mode: default for new chat threads and `codex exec --sandbox`. */
  codexSandbox: CodexSandboxMode
  /** Default workspace directory for the Codex and Muse chat pages; empty = current DSH workspace (or the most recent registered workspace). */
  defaultWorkspace: string
  /** Default approval policy for new Codex chat threads. */
  codexApprovalPolicy: CodexApprovalPolicy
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
  codexEnabled: Schema.boolean().default(true).description('Enable the Codex agent in the Agent 会话 page and expose the codex_delegate tool (OpenAI Codex CLI must be installed and logged in).'),
  codexCommand: Schema.string().default('').description('Path to the codex executable. Empty = resolve `codex` on PATH.'),
  codexModel: Schema.string().default('').description('Default Codex model for the chat page (and optional --model for codex_delegate). Empty = use Codex default.'),
  codexSandbox: Schema.union([...CODEX_SANDBOX_MODES]).default('workspace-write').description('Codex sandbox mode: default for new chat threads and passed to codex exec --sandbox.'),
  defaultWorkspace: Schema.string().default('').description('Default workspace directory for the Codex and Muse chat pages. Empty = use the current DSH working directory, then the most recent registered DSH workspace. The workspace chosen in the 新建会话 dialog overrides this and is remembered per agent.'),
  codexApprovalPolicy: Schema.union([...CODEX_APPROVAL_POLICIES]).default('on-request').description('Default Codex approval policy for new chat threads (on-request asks when needed; never disables prompts; untrusted is stricter).'),
  museEnabled: Schema.boolean().default(true).description('Enable the Muse agent in the Agent 会话 page and expose the muse_delegate tool (Meta Muse Code CLI must be installed and logged in).'),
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
  defaultWorkspace: '',
  codexApprovalPolicy: 'on-request',
  museEnabled: true,
  museCommand: '',
  museApprovalMode: 'allowAll',
  timeoutSec: 1_800,
  maxResultChars: 12_000,
}
