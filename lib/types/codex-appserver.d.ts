/**
 * Minimal JSON-RPC client for OpenAI Codex's official `codex app-server`
 * (newline-delimited JSON over stdio). Orca Desktop uses the same protocol for
 * its Codex chat surface; it keeps one server process alive and drives many
 * turns in one thread.
 */
export interface CodexNotification {
    method: string;
    params?: Record<string, unknown>;
}
export interface CodexServerRequest {
    id: number | string;
    method: string;
    params?: Record<string, unknown>;
}
export interface CodexLoggerLike {
    info?: (message: string) => void;
    warn?: (message: string) => void;
    error?: (message: string) => void;
}
export interface CodexAppServerClientOptions {
    /** Explicit codex path/command; omitted resolves `codex` on PATH. */
    command?: string;
    logger?: CodexLoggerLike;
    env?: NodeJS.ProcessEnv;
    onNotification: (notification: CodexNotification) => void;
    onServerRequest: (request: CodexServerRequest) => void;
    onExit?: (reason: string) => void;
    onStderr?: (chunk: string) => void;
}
declare function errorMessage(error: unknown): string;
export declare class CodexAppServerClient {
    private readonly options;
    private child;
    private nextId;
    private readonly pending;
    private buffer;
    private started;
    private startPromise;
    private closing;
    private exited;
    private stderrTail;
    constructor(options: CodexAppServerClientOptions);
    get running(): boolean;
    private log;
    private write;
    /** Spawn the server, perform the initialize handshake, and return when ready. */
    start(): Promise<void>;
    private startInternal;
    private handleExit;
    private handleLine;
    request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
    notify(method: string, params?: Record<string, unknown>): void;
    respond(id: number | string, result: unknown): void;
    respondError(id: number | string, code: number, message: string): void;
    close(): Promise<void>;
}
export { errorMessage };
//# sourceMappingURL=codex-appserver.d.ts.map