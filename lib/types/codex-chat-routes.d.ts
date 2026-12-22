import type { CodexLoggerLike } from './codex-appserver.js';
/** Plugin-owned loopback HTTP surfaces for the Codex and Muse chat pages. */
export declare const CODEX_CHAT_ROUTE_BASE = "/plugins/dsh-agent-delegation";
export declare const MUSE_CHAT_ROUTE_BASE = "/plugins/dsh-agent-delegation/muse";
export declare const CODEX_CHAT_ROUTES: {
    readonly state: "/plugins/dsh-agent-delegation/state";
    readonly events: "/plugins/dsh-agent-delegation/events";
    readonly action: "/plugins/dsh-agent-delegation/action";
};
export declare const MUSE_CHAT_ROUTES: {
    readonly state: "/plugins/dsh-agent-delegation/muse/state";
    readonly events: "/plugins/dsh-agent-delegation/muse/events";
    readonly action: "/plugins/dsh-agent-delegation/muse/action";
};
/** Structural surface every chat host service (Codex, Muse) provides to the routes. */
export interface ChatRouteServiceLike {
    getSnapshot(): unknown;
    ensureReady(): Promise<void>;
    subscribe(listener: (snapshot: any) => void): () => void;
    refresh(): Promise<unknown>;
    saveSettings(patch: Record<string, unknown>): Promise<unknown>;
    newThread(): Promise<unknown>;
    selectThread(threadId: string): Promise<unknown>;
    send(text: string): Promise<unknown>;
    interrupt(): Promise<unknown>;
    answerApproval(id: string, choiceId: string): Promise<unknown>;
}
declare function describe(error: unknown): string;
/**
 * Register state/events/action routes for one chat provider when the profile
 * has a webServer. All routes are loopback-only, require the same-origin page,
 * and POSTs must carry the plugin's own header in addition to JSON content type.
 */
export declare function registerChatRoutes(ctx: unknown, service: ChatRouteServiceLike, options: {
    basePath: string;
    label: string;
    logger?: CodexLoggerLike;
}): void;
export declare function registerCodexChatRoutes(ctx: unknown, service: ChatRouteServiceLike, logger?: CodexLoggerLike): void;
export declare function registerMuseChatRoutes(ctx: unknown, service: ChatRouteServiceLike, logger?: CodexLoggerLike): void;
export { describe as describeError };
//# sourceMappingURL=codex-chat-routes.d.ts.map