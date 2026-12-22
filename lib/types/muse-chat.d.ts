import type { CodexLoggerLike } from './codex-appserver.js';
/**
 * Stateful host service for the Muse chat page. It drives the official
 * `@muse-code/sdk` (Muse Session Protocol) over one long-lived `muse serve`
 * child: one active session, persistent multi-turn, streaming turn items and
 * deltas, user-only approvals, subscription usage, model/effort selection and
 * a saved settings menu.
 */
export declare const MUSE_APPROVAL_MODES: readonly ["onRequest", "promptUnmatched", "allowAll", "denyUnmatched"];
export type MuseChatApprovalMode = (typeof MUSE_APPROVAL_MODES)[number];
export interface MuseChatSettings {
    workspace: string;
    model: string;
    effort: string;
    approvalPolicy: MuseChatApprovalMode;
    /** Muse has no Codex-style sandbox modes; this is always 'trusted'. */
    sandbox: string;
}
export interface MuseChatModelView {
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
export interface MuseChatThreadSummary {
    id: string;
    name: string;
    preview: string;
    model: string | null;
    updatedAt: number;
    status: string;
}
export interface MuseChatTurnView {
    id: string;
    status: string;
    error: string | null;
    items: Array<Record<string, unknown>>;
}
export interface MuseChatApprovalView {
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
    choices: Array<{
        id: string;
        label: string;
        decision: unknown;
    }>;
    createdAt: number;
}
export interface MuseChatTokenUsageView {
    totalTokens: number;
    lastTokens: number;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    contextWindow: number | null;
}
export interface MuseChatSnapshot {
    revision: number;
    phase: 'idle' | 'starting' | 'ready' | 'error';
    ready: boolean;
    busy: boolean;
    error: string | null;
    settings: MuseChatSettings;
    models: MuseChatModelView[];
    account: {
        type: string;
        email: string | null;
        planType: string | null;
        workspaceName?: string | null;
    } | null;
    rateLimits: Record<string, unknown> | null;
    rateLimitError: string | null;
    threads: MuseChatThreadSummary[];
    activeThreadId: string | null;
    thread: {
        id: string;
        name: string;
        preview: string;
        model: string | null;
        effort: string | null;
        cwd: string | null;
    } | null;
    turns: MuseChatTurnView[];
    approvals: MuseChatApprovalView[];
    plan: null;
    tokenUsage: MuseChatTokenUsageView | null;
    warnings: string[];
    updatedAt: number;
}
export interface MuseTurnLike {
    turnId: string;
    items?: () => AsyncIterable<Record<string, unknown>>;
    deltas?: () => AsyncIterable<Record<string, unknown>>;
    completed: Promise<unknown>;
    interrupt?: (options?: Record<string, unknown>) => Promise<unknown>;
}
export interface MuseSessionLike {
    sessionId: string;
    modelId?: string | null;
    name?: string;
    title?: string;
    firstUserPrompt?: string;
    workspaceRoot?: string | null;
    updatedAt?: string;
    fold?: unknown;
    onApproval?: (handler: (request: Record<string, unknown>) => Promise<{
        choiceId: string;
    }>) => void;
    onApprovalError?: (handler: (failure: unknown) => void) => void;
    sendUserTurn: (options: Record<string, unknown>) => Promise<MuseTurnLike>;
    setModel?: (selection: Record<string, unknown>) => Promise<unknown>;
    setReasoningEffort?: (effort: string) => Promise<unknown>;
    setApprovalMode?: (mode: string) => Promise<unknown>;
    leave?: (options?: Record<string, unknown>) => Promise<unknown>;
}
export interface MuseClientLike {
    startSession(options: Record<string, unknown>): Promise<MuseSessionLike>;
    resumeSession(options: Record<string, unknown>): Promise<{
        session?: MuseSessionLike;
        history?: {
            items?: unknown[] | null;
        };
        lastTurn?: Record<string, unknown>;
        [key: string]: unknown;
    }>;
    listModels(options?: Record<string, unknown>): Promise<{
        models?: Array<Record<string, unknown>>;
    }>;
    listSessions(options?: Record<string, unknown>): Promise<{
        sessions?: Array<Record<string, unknown>>;
    }>;
    readUsage(): Promise<{
        usage?: Record<string, unknown>;
    }>;
    close(): Promise<void>;
    closed?: Promise<void>;
}
export interface MuseChatServiceOptions {
    museCommand?: string;
    defaultWorkspace?: string;
    defaultModel?: string;
    defaultApprovalPolicy?: MuseChatApprovalMode;
    resolveWorkspace?: () => string | undefined;
    stateFile?: string;
    logger?: CodexLoggerLike;
    broadcastMs?: number;
    /** Test seam: replace `MuseClient.spawn`. */
    createClient?: (options: {
        museBin?: string;
        workspace: string;
    }) => Promise<MuseClientLike>;
}
declare function describe(error: unknown): string;
declare function defaultStateFile(): string;
export declare class MuseChatService {
    private readonly options;
    private readonly stateFile;
    private readonly broadcastMs;
    private readonly listeners;
    private readonly pendingApprovals;
    private readonly rawItems;
    private readonly suppressedSessions;
    private readonly rawModels;
    private state;
    private revision;
    private client;
    private session;
    private activeTurn;
    private activeTurnId;
    private ensurePromise;
    private refreshTimer;
    private broadcastTimer;
    private lastBroadcastAt;
    private disposed;
    private restoreAttempted;
    private itemCounter;
    private readonly now;
    constructor(options?: MuseChatServiceOptions);
    getSnapshot(): MuseChatSnapshot;
    subscribe(listener: (snapshot: MuseChatSnapshot) => void): () => void;
    ensureReady(): Promise<void>;
    private ensureReadyInternal;
    private createClient;
    refresh(): Promise<MuseChatSnapshot>;
    saveSettings(patch: Partial<MuseChatSettings>): Promise<MuseChatSnapshot>;
    newThread(): Promise<MuseChatSnapshot>;
    selectThread(threadId: string): Promise<MuseChatSnapshot>;
    send(text: string): Promise<{
        threadId: string;
        turnId: string;
    }>;
    interrupt(): Promise<MuseChatSnapshot>;
    answerApproval(id: string, choiceId: string): Promise<MuseChatSnapshot>;
    dispose(): Promise<void>;
    private initialState;
    private defaultWorkspace;
    private loadPersisted;
    private persist;
    private refreshUsageInternal;
    private loadModelsInternal;
    private currentModel;
    private ensureEffortValid;
    private reconcileSettings;
    private loadThreadsInternal;
    private attachSession;
    private applySettingsToSession;
    private threadViewFromSession;
    private rememberSession;
    private resumeSessionInternal;
    private turnsFromResume;
    private followTurn;
    private finishTurn;
    private finishTurnWithError;
    private applyTurnTerminal;
    private currentModelRaw;
    private withLoginHint;
    private museItemToView;
    private applyMuseItem;
    private applyMuseDelta;
    private handleApprovalRequest;
    private settlePendingApprovals;
    private handleClientClosed;
    private scheduleAfterTurn;
    private clearActiveThread;
    private upsertTurn;
    private ensureTurn;
    private pushWarning;
    private touch;
    private flushBroadcast;
}
export { defaultStateFile, describe as describeMuseError };
//# sourceMappingURL=muse-chat.d.ts.map