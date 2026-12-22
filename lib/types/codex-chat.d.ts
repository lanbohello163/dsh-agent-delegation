import { type CodexLoggerLike } from './codex-appserver.js';
import { type CodexApprovalPolicy, type CodexSandboxMode } from './config.js';
/**
 * Stateful host service for the Codex chat page. One long-lived official
 * `codex app-server` process drives one active thread at a time; the page
 * receives snapshots over SSE and sends commands through POST actions.
 */
export interface CodexChatSettings {
    workspace: string;
    model: string;
    effort: string;
    approvalPolicy: CodexApprovalPolicy;
    sandbox: CodexSandboxMode;
}
export interface CodexModelView {
    id: string;
    displayName: string;
    description: string;
    isDefault: boolean;
    defaultEffort: string;
    efforts: Array<{
        value: string;
        label: string;
        description: string;
    }>;
}
export interface CodexThreadSummary {
    id: string;
    name: string;
    preview: string;
    model: string | null;
    updatedAt: number;
    status: string;
}
export interface CodexTurnView {
    id: string;
    status: string;
    error: string | null;
    items: Array<Record<string, unknown>>;
}
export interface CodexApprovalChoice {
    id: string;
    label: string;
    decision: unknown;
}
export interface CodexApprovalView {
    id: string;
    method: string;
    kind: 'command' | 'fileChange';
    threadId: string;
    turnId: string;
    itemId: string;
    title: string;
    command?: string;
    cwd?: string;
    reason?: string;
    grantRoot?: string;
    choices: CodexApprovalChoice[];
    createdAt: number;
}
export interface CodexTokenUsageView {
    totalTokens: number;
    /** Tokens in the most recent turn's context snapshot (used for the context window meter). */
    lastTokens: number;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    contextWindow: number | null;
}
export interface CodexChatSnapshot {
    revision: number;
    phase: 'idle' | 'starting' | 'ready' | 'error';
    ready: boolean;
    busy: boolean;
    error: string | null;
    settings: CodexChatSettings;
    models: CodexModelView[];
    account: {
        type: string;
        email: string | null;
        planType: string | null;
        workspaceName?: string | null;
    } | null;
    rateLimits: Record<string, unknown> | null;
    rateLimitError: string | null;
    threads: CodexThreadSummary[];
    activeThreadId: string | null;
    thread: {
        id: string;
        name: string;
        preview: string;
        model: string | null;
        effort: string | null;
        cwd: string | null;
    } | null;
    turns: CodexTurnView[];
    approvals: CodexApprovalView[];
    plan: {
        explanation: string | null;
        steps: Array<{
            step: string;
            status: string;
        }>;
    } | null;
    tokenUsage: CodexTokenUsageView | null;
    warnings: string[];
    updatedAt: number;
}
export interface CodexChatServiceOptions {
    codexCommand?: string;
    defaultModel?: string;
    defaultSandbox?: CodexSandboxMode;
    defaultApprovalPolicy?: CodexApprovalPolicy;
    defaultWorkspace?: string;
    /** Resolve the current DSH workspace when nothing was saved or configured. */
    resolveWorkspace?: () => string | undefined;
    stateFile?: string;
    logger?: CodexLoggerLike;
    /** Coalesce snapshot broadcasts (default 80ms). */
    broadcastMs?: number;
}
/** Convert the UI sandbox mode into the `SandboxPolicy` object `turn/start` expects. */
export declare function sandboxPolicyFor(mode: CodexSandboxMode, cwd: string): Record<string, unknown>;
export declare function approvalChoices(method: string, params: Record<string, unknown>): CodexApprovalChoice[];
declare function defaultStateFile(): string;
export declare class CodexChatService {
    private readonly options;
    private readonly client;
    private readonly stateFile;
    private readonly broadcastMs;
    private readonly listeners;
    private readonly approvals;
    private readonly suppressedThreads;
    private state;
    private revision;
    private ensurePromise;
    private refreshAfterTurnTimer;
    private broadcastTimer;
    private lastBroadcastAt;
    private activeTurnId;
    private disposed;
    private restoreAttempted;
    private readonly now;
    constructor(options?: CodexChatServiceOptions);
    getSnapshot(): CodexChatSnapshot;
    subscribe(listener: (snapshot: CodexChatSnapshot) => void): () => void;
    /** Start the app-server and load account, models, threads (idempotent). */
    ensureReady(): Promise<void>;
    private ensureReadyInternal;
    refresh(): Promise<CodexChatSnapshot>;
    saveSettings(patch: Partial<CodexChatSettings>): Promise<CodexChatSnapshot>;
    /** Clear the active thread so the next prompt starts a fresh Codex thread. */
    newThread(): Promise<CodexChatSnapshot>;
    selectThread(threadId: string): Promise<CodexChatSnapshot>;
    send(text: string): Promise<{
        threadId: string;
        turnId: string;
    }>;
    interrupt(): Promise<CodexChatSnapshot>;
    answerApproval(id: string, choiceId: string): Promise<CodexChatSnapshot>;
    dispose(): Promise<void>;
    private initialState;
    private defaultWorkspace;
    private loadPersisted;
    private persist;
    private loadModelsInternal;
    private currentModel;
    private ensureEffortValid;
    private reconcileSettings;
    private refreshAccountInternal;
    private loadThreadsInternal;
    private resumeThreadInternal;
    private applyThread;
    private clearActiveThread;
    private syncApprovals;
    private handleNotification;
    private handleServerRequest;
    private handleExit;
    private scheduleThreadsRefresh;
    private scheduleRefreshAfterTurn;
    private upsertTurn;
    private ensureTurn;
    private upsertItem;
    private ensureItem;
    private pushWarning;
    private touch;
    private flushBroadcast;
}
export { defaultStateFile };
//# sourceMappingURL=codex-chat.d.ts.map