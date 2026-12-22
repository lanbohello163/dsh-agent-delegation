/**
 * DSH plugin: delegate self-contained tasks to external coding agents.
 *
 * v0.2 adds a full Codex chat page (persistent multi-turn threads, streaming
 * events, approvals, model/effort selection and subscription quota) built on
 * the official `codex app-server` JSON-RPC protocol, alongside the one-shot
 * tools:
 *  - `codex_delegate` → OpenAI Codex CLI's official `codex exec` mode
 *  - `muse_delegate`  → Meta Muse Code via the official `@muse-code/sdk` (MSP)
 *
 * Both run in the caller's workspace and return only the external agent's
 * final answer. They are one-shot: no follow-up messages, no context sharing.
 */
import type { Context } from '@deepseek-ai/cordis';
import { type Config as ConfigType } from './config.js';
import { DelegationError } from './codex-run.js';
export { Config } from './config.js';
export { DEFAULT_CONFIG } from './config.js';
export { runCodex, buildCodexExecArgs, parseCodexJsonl, resolveCodexLaunch, launchForCodexCandidate } from './codex-run.js';
export { resolveMuseBinary, runMuse } from './muse-run.js';
export type { MuseClientLike, MuseRunOptions, MuseSessionLike, MuseSpawn } from './muse-run.js';
export type { Config as AgentDelegationConfig } from './config.js';
export { CodexAppServerClient } from './codex-appserver.js';
export { CodexChatService, approvalChoices, sandboxPolicyFor } from './codex-chat.js';
export type { CodexChatSettings, CodexChatSnapshot, CodexChatServiceOptions } from './codex-chat.js';
export { registerCodexChatRoutes } from './codex-chat-routes.js';
export { registerMuseChatRoutes, registerChatRoutes } from './codex-chat-routes.js';
export { MuseChatService } from './muse-chat.js';
export type { MuseChatSettings, MuseChatSnapshot, MuseChatServiceOptions } from './muse-chat.js';
export { CHAT_PROVIDERS, registerChatProviders, resolveDshWorkspace } from './chat-providers.js';
export type { ChatProviderDescriptor } from './chat-providers.js';
export declare const name = "agent-delegation";
export declare const inject: string[];
export declare function apply(ctx: Context, config?: ConfigType): void;
export { DelegationError };
//# sourceMappingURL=index.d.ts.map