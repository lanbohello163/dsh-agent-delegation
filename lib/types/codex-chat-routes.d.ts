import type { CodexChatService } from './codex-chat.js';
import type { CodexLoggerLike } from './codex-appserver.js';
/** Plugin-owned loopback HTTP surface for the Codex chat page. */
export declare const CODEX_CHAT_ROUTE_BASE = "/plugins/dsh-agent-delegation";
export declare const CODEX_CHAT_ROUTES: {
    readonly state: "/plugins/dsh-agent-delegation/state";
    readonly events: "/plugins/dsh-agent-delegation/events";
    readonly action: "/plugins/dsh-agent-delegation/action";
};
declare function describe(error: unknown): string;
/**
 * Register the state/events/action routes when the profile has a webServer.
 * All routes are loopback-only, require the same-origin page, and POSTs must
 * carry the plugin's own header in addition to JSON content type.
 */
export declare function registerCodexChatRoutes(ctx: unknown, service: CodexChatService, logger?: CodexLoggerLike): void;
export { describe as describeError };
//# sourceMappingURL=codex-chat-routes.d.ts.map