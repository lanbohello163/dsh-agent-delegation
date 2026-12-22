import Schema from '@deepseek-ai/schemastery';
export declare const CODEX_SANDBOX_MODES: readonly ["read-only", "workspace-write", "danger-full-access"];
export type CodexSandboxMode = (typeof CODEX_SANDBOX_MODES)[number];
export declare const MUSE_APPROVAL_MODES: readonly ["allowAll", "promptUnmatched", "onRequest", "denyUnmatched"];
export type MuseApprovalMode = (typeof MUSE_APPROVAL_MODES)[number];
export interface Config {
    /** Register the codex_delegate tool. */
    codexEnabled: boolean;
    /** Codex executable/script; empty = find `codex` on PATH. */
    codexCommand: string;
    /** Optional `--model` passed to Codex; empty = Codex native default. */
    codexModel: string;
    /** Codex sandbox mode for `codex exec --sandbox`. */
    codexSandbox: CodexSandboxMode;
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