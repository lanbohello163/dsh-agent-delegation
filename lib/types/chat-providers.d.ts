import type { Config } from './config.js';
import { type ChatRouteServiceLike } from './codex-chat-routes.js';
import type { CodexLoggerLike } from './codex-appserver.js';
/**
 * Registry of chat providers exposed behind the single "Agent 会话" entry.
 * Adding another external agent means adding one descriptor here plus its
 * service and a matching `ChatPageConfig` in the browser half; the sidebar
 * entry, provider tabs, "new session with …" menu, shared HTTP guard and
 * authentication are already generic.
 */
export interface ChatProviderDescriptor {
    id: string;
    enabled: (settings: Config) => boolean;
    create: (settings: Config, resolveWorkspace: () => string | undefined, logger?: CodexLoggerLike) => ChatRouteServiceLike & {
        dispose(): Promise<void>;
    };
    registerRoutes: (ctx: unknown, service: ChatRouteServiceLike, logger?: CodexLoggerLike) => void;
}
export declare const CHAT_PROVIDERS: readonly ChatProviderDescriptor[];
/** Resolve the default workspace for the chat pages from the DSH context. */
export declare function resolveDshWorkspace(ctx: unknown): string | undefined;
/**
 * Create every enabled chat provider service, wire its dispose lifecycle and
 * register its routes under the plugin's `/plugins/dsh-agent-delegation`
 * namespace. Returns the ids that were registered (for diagnostics/tests).
 */
export declare function registerChatProviders(ctx: unknown, settings: Config, logger?: CodexLoggerLike): string[];
//# sourceMappingURL=chat-providers.d.ts.map