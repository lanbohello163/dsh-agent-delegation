/**
 * DSH plugin: delegate self-contained tasks to external coding agents.
 *
 * v0.1 exposes two model-facing tools:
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
export declare const name = "agent-delegation";
export declare const inject: string[];
export declare function apply(ctx: Context, config?: ConfigType): void;
export { DelegationError };
//# sourceMappingURL=index.d.ts.map