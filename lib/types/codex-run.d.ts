/**
 * Thin, official-CLI-only wrapper around OpenAI Codex's non-interactive mode:
 * `codex exec`. It uses the user's existing Codex login/config and never
 * touches credentials or browser sessions.
 */
export type CodexSandbox = 'read-only' | 'workspace-write' | 'danger-full-access';
export interface CodexRunOptions {
    prompt: string;
    cwd: string;
    /** Explicit codex script/executable; omitted resolves `codex` on PATH. */
    command?: string;
    model?: string;
    sandbox?: CodexSandbox;
    timeoutSec?: number;
    maxResultChars?: number;
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
}
export interface CodexRunResult {
    text: string;
    truncated: boolean;
    exitCode: number | null;
    durationMs: number;
}
export declare class DelegationError extends Error {
    constructor(message: string);
}
export interface CodexLaunch {
    executable: string;
    prefixArgs: string[];
    /** Fall back to cmd.exe only for .cmd files that do not expose their node script. */
    shell?: boolean;
    source: string;
}
/** Resolve one PATH candidate (or explicit path) to an executable invocation. */
export declare function launchForCodexCandidate(candidate: string): CodexLaunch;
/** Resolve the Codex CLI invocation from config or PATH. */
export declare function resolveCodexLaunch(command?: string): CodexLaunch | undefined;
/**
 * Build the argv for `codex exec` (excluding the executable and its prefix
 * arguments). The prompt is sent on stdin (`-`) so it never appears in argv.
 */
export declare function buildCodexExecArgs(options: {
    cwd: string;
    outputFile: string;
    sandbox?: CodexSandbox;
    model?: string;
}): string[];
interface ParsedCodexStdout {
    agentText?: string;
    errorText?: string;
}
/** Parse `codex exec --json` JSONL output (best effort). */
export declare function parseCodexJsonl(stdout: string): ParsedCodexStdout;
export declare function runCodex(options: CodexRunOptions): Promise<CodexRunResult>;
export {};
//# sourceMappingURL=codex-run.d.ts.map