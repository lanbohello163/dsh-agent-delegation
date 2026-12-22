import type { MuseApprovalMode } from './config.js';
/**
 * Meta Muse Code wrapper built on the official `@muse-code/sdk`
 * (Muse Session Protocol). It spawns the user's installed `muse` CLI with
 * `serve`, opens a session in the given workspace, runs one turn with the
 * prompt, and closes the client. No browser automation, token scraping, or
 * private APIs are involved.
 */
export interface MuseSessionLike {
    run(prompt: string, options?: {
        signal?: AbortSignal;
    }): Promise<{
        finalText?: string;
        outcome?: unknown;
    }>;
}
export interface MuseClientLike {
    startSession(options: {
        workspaceRoot: string;
        approvalMode?: MuseApprovalMode;
    }): Promise<MuseSessionLike>;
    close(): Promise<void>;
}
export type MuseSpawn = (options: Record<string, unknown>) => Promise<MuseClientLike>;
export interface MuseRunOptions {
    prompt: string;
    cwd: string;
    /** Explicit path to the `muse` executable; omitted lets the SDK discover it on PATH. */
    command?: string;
    /** Muse session approval mode; omitted uses the Muse host default. */
    approvalMode?: MuseApprovalMode;
    timeoutSec?: number;
    maxResultChars?: number;
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
    /** Test seam: replace the SDK spawn (defaults to MuseClient.spawn from @muse-code/sdk). */
    spawnMuse?: MuseSpawn;
    /** Test seam: replace the muse binary resolver. */
    resolveBinary?: (command?: string) => string | undefined;
}
export interface MuseRunResult {
    text: string;
    truncated: boolean;
    durationMs: number;
}
/**
 * Resolve the real Muse executable. The official Windows installer exposes
 * only a `muse.cmd` shim (its directory is on PATH), while `MuseClient.spawn`
 * looks for `muse.exe` and spawns it without a shell. Resolve the native
 * versioned binary beside the shim so `museCommand` can stay empty.
 */
export declare function resolveMuseBinary(command?: string): string | undefined;
export declare function runMuse(options: MuseRunOptions): Promise<MuseRunResult>;
//# sourceMappingURL=muse-run.d.ts.map