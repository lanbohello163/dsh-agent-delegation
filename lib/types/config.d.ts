import Schema from '@deepseek-ai/schemastery';
export declare const CODEX_SANDBOX_MODES: readonly ["read-only", "workspace-write", "danger-full-access"];
export type CodexSandboxMode = (typeof CODEX_SANDBOX_MODES)[number];
export declare const MUSE_APPROVAL_MODES: readonly ["allowAll", "promptUnmatched", "onRequest", "denyUnmatched"];
export type MuseApprovalMode = (typeof MUSE_APPROVAL_MODES)[number];
export declare const CODEX_APPROVAL_POLICIES: readonly ["on-request", "untrusted", "never"];
export type CodexApprovalPolicy = (typeof CODEX_APPROVAL_POLICIES)[number];
export interface Config {
    /** Register the codex_delegate tool and the Codex chat page. */
    codexEnabled: boolean;
    /** Codex executable/script; empty = find `codex` on PATH. */
    codexCommand: string;
    /** Default model for the Codex chat page (and optional `--model` for codex_delegate); empty = Codex default. */
    codexModel: string;
    /** Codex sandbox mode: default for new chat threads and `codex exec --sandbox`. */
    codexSandbox: CodexSandboxMode;
    /** Default workspace directory for the Codex and Muse chat pages; empty = current DSH workspace (or the most recent registered workspace). */
    defaultWorkspace: string;
    /** Default approval policy for new Codex chat threads. */
    codexApprovalPolicy: CodexApprovalPolicy;
    /** Register the muse_delegate tool. */
    museEnabled: boolean;
    /** Muse CLI executable; empty = find `muse` on PATH through the official SDK. */
    museCommand: string;
    /** Muse Code session approval mode (Muse's own sandbox stays on by default). */
    museApprovalMode: MuseApprovalMode;
    /** Cooperative timeout for one delegation in seconds; 0 = no plugin-imposed timeout. */
    timeoutSec: number;
    /** Truncate tool-visible results beyond this many characters. */
    maxResultChars: number;
}
export declare const Config: Schema<Config>;
export declare const DEFAULT_CONFIG: Config;
//# sourceMappingURL=config.d.ts.map