// src/index.ts
import { defineTool } from "@deepseek-ai/dsh-tools";

// src/config.ts
import Schema from "@deepseek-ai/schemastery";
var CODEX_SANDBOX_MODES = ["read-only", "workspace-write", "danger-full-access"];
var MUSE_APPROVAL_MODES = ["allowAll", "promptUnmatched", "onRequest", "denyUnmatched"];
var Config = Schema.object({
  codexEnabled: Schema.boolean().default(true).description("Expose the codex_delegate tool (OpenAI Codex CLI must be installed and logged in)."),
  codexCommand: Schema.string().default("").description("Path to the codex executable. Empty = resolve `codex` on PATH."),
  codexModel: Schema.string().default("").description("Optional Codex model override. Empty = use Codex native default."),
  codexSandbox: Schema.union([...CODEX_SANDBOX_MODES]).default("workspace-write").description("Codex sandbox mode passed to codex exec --sandbox."),
  museEnabled: Schema.boolean().default(true).description("Expose the muse_delegate tool (Meta Muse Code CLI must be installed and logged in)."),
  museCommand: Schema.string().default("").description("Path to the muse executable. Empty = use the SDK PATH discovery."),
  museApprovalMode: Schema.union([...MUSE_APPROVAL_MODES]).default("allowAll").description("Muse Code tool-approval mode for the delegated session. allowAll = no per-tool prompts (Muse host sandbox still applies); denyUnmatched = only policy-matched tools."),
  timeoutSec: Schema.number().min(0).max(86400).default(1800).description("Cooperative timeout for one external-agent call in seconds (0 = no plugin timeout)."),
  maxResultChars: Schema.number().min(500).max(2e5).default(12e3).description("Maximum characters of the external agent final answer returned to the model.")
});
var DEFAULT_CONFIG = {
  codexEnabled: true,
  codexCommand: "",
  codexModel: "",
  codexSandbox: "workspace-write",
  museEnabled: true,
  museCommand: "",
  museApprovalMode: "allowAll",
  timeoutSec: 1800,
  maxResultChars: 12e3
};

// src/codex-run.ts
import { execFileSync, spawn } from "child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
var DelegationError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "DelegationError";
  }
};
function whereCandidates(name2) {
  try {
    const tool = process.platform === "win32" ? "where.exe" : "which";
    const output = execFileSync(tool, [name2], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true
    });
    return output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  } catch {
    return [];
  }
}
function launchForCodexCandidate(candidate) {
  const lower = candidate.toLowerCase();
  if (process.platform === "win32" && !/\.(?:exe|cmd|bat|js|mjs|cjs)$/.test(lower)) {
    throw new DelegationError(
      `codexCommand \u6307\u5411\u4E86\u65E0\u6CD5\u76F4\u63A5\u6267\u884C\u7684\u811A\u672C "${candidate}"\uFF1B\u8BF7\u4F7F\u7528\u540C\u76EE\u5F55\u7684 codex.cmd / codex.exe\uFF0C\u6216\u7559\u7A7A\u8BA9\u63D2\u4EF6\u81EA\u52A8\u53D1\u73B0\u3002`
    );
  }
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return { executable: process.execPath, prefixArgs: [candidate], source: candidate };
  }
  if (process.platform === "win32") {
    if (lower.endsWith(".exe")) return { executable: candidate, prefixArgs: [], source: candidate };
    if (lower.endsWith(".cmd") || lower.endsWith(".bat")) {
      const script = join(dirname(candidate), "node_modules", "@openai", "codex", "bin", "codex.js");
      if (existsSync(script)) {
        const node = join(dirname(candidate), "node.exe");
        return {
          executable: existsSync(node) ? node : "node",
          prefixArgs: [script],
          source: candidate
        };
      }
      return { executable: candidate, prefixArgs: [], shell: true, source: candidate };
    }
    if (lower.endsWith(".ps1")) {
      throw new DelegationError("codexCommand \u6307\u5411\u4E86 .ps1 \u811A\u672C\uFF1B\u8BF7\u6539\u4E3A codex.cmd / codex.exe\uFF0C\u6216\u7559\u7A7A\u81EA\u52A8\u53D1\u73B0\u3002");
    }
  }
  return { executable: candidate, prefixArgs: [], source: candidate };
}
function resolveCodexLaunch(command) {
  const configured = (command ?? "").trim();
  if (configured.length > 0) {
    if (existsSync(configured) || configured.includes("/") || configured.includes("\\")) {
      return launchForCodexCandidate(configured);
    }
    const found2 = whereCandidates(configured);
    return found2.length > 0 ? launchForCodexCandidate(found2[0]) : void 0;
  }
  const found = whereCandidates("codex");
  for (const candidate of found) {
    try {
      return launchForCodexCandidate(candidate);
    } catch {
    }
  }
  return void 0;
}
function quoteForCmd(arg) {
  if (arg.length === 0) return '""';
  if (!/[\s"&|<>^()%]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}
function buildCodexExecArgs(options) {
  return [
    "exec",
    "--skip-git-repo-check",
    "--json",
    "--color",
    "never",
    "--sandbox",
    options.sandbox ?? "workspace-write",
    "--cd",
    options.cwd,
    "--output-last-message",
    options.outputFile,
    ...options.model !== void 0 && options.model.length > 0 ? ["--model", options.model] : [],
    "-"
  ];
}
function parseCodexJsonl(stdout) {
  let agentText;
  let errorText;
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const record = parsed;
    const type = record.type;
    if (type === "item.completed" || type === "item.updated") {
      const item = record.item;
      if (typeof item === "object" && item !== null) {
        const itemRecord = item;
        if (itemRecord.type === "agent_message" && typeof itemRecord.text === "string") {
          agentText = itemRecord.text;
        }
      }
    } else if (type === "error") {
      const message = record.message ?? record.error;
      if (typeof message === "string") errorText = message;
      else if (typeof message === "object" && message !== null && typeof message.message === "string") {
        errorText = message.message;
      }
    } else if (type === "turn.failed") {
      const error = record.error;
      if (typeof error === "object" && error !== null && typeof error.message === "string") {
        errorText = error.message;
      } else if (typeof error === "string") errorText = error;
    }
  }
  return {
    ...agentText === void 0 ? {} : { agentText },
    ...errorText === void 0 ? {} : { errorText }
  };
}
function truncate(text, max) {
  if (text.length <= max) return { text, truncated: false };
  return { text: `${text.slice(0, Math.max(0, max - 1))}\u2026`, truncated: true };
}
function tail(text, max = 1500) {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : trimmed.slice(-max);
}
function isAborted(signal) {
  return signal?.aborted === true;
}
function killTree(child) {
  if (child.pid === void 0) {
    try {
      child.kill();
    } catch {
    }
    return;
  }
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } catch {
      try {
        child.kill();
      } catch {
      }
    }
    return;
  }
  try {
    child.kill("SIGTERM");
  } catch {
  }
}
async function runCodex(options) {
  if (isAborted(options.signal)) throw new DelegationError("Codex \u8C03\u7528\u5728\u542F\u52A8\u524D\u5DF2\u88AB\u53D6\u6D88\u3002");
  const launch = resolveCodexLaunch(options.command);
  if (launch === void 0) {
    throw new DelegationError(
      "\u627E\u4E0D\u5230 Codex CLI\u3002\u8BF7\u786E\u8BA4\u5DF2\u5B89\u88C5 OpenAI Codex CLI \u5E76\u767B\u5F55\uFF08codex login\uFF09\uFF0C\u6216\u5728\u63D2\u4EF6\u8BBE\u7F6E\u4E2D\u586B\u5199 codexCommand \u5B8C\u6574\u8DEF\u5F84\u3002"
    );
  }
  const started = Date.now();
  const tempDir = mkdtempSync(join(tmpdir(), "dsh-agent-delegation-"));
  const outputFile = join(tempDir, "last-message.txt");
  const args = [...launch.prefixArgs, ...buildCodexExecArgs({
    cwd: options.cwd,
    outputFile,
    ...options.sandbox === void 0 ? {} : { sandbox: options.sandbox },
    ...options.model === void 0 ? {} : { model: options.model }
  })];
  const spawnArgs = launch.shell === true ? args.map(quoteForCmd) : args;
  const executable = launch.shell === true ? quoteForCmd(launch.executable) : launch.executable;
  let child;
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  let aborted = false;
  let timer;
  const onAbort = () => {
    aborted = true;
    if (child !== void 0) killTree(child);
  };
  try {
    child = spawn(executable, spawnArgs, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env ?? {}, ...launch.executable === process.execPath ? { ELECTRON_RUN_AS_NODE: "1" } : {} },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      ...launch.shell === true ? { shell: true } : {}
    });
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      if (stdout.length < 4e6) stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 2e5) stderr += chunk;
    });
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (isAborted(options.signal)) onAbort();
    const timeoutMs = options.timeoutSec === void 0 || options.timeoutSec <= 0 ? 0 : options.timeoutSec * 1e3;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        if (child !== void 0) killTree(child);
      }, timeoutMs);
      timer.unref?.();
    }
    child.stdin?.on("error", () => {
    });
    child.stdin?.end(options.prompt, "utf8");
    const exit = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    const durationMs = Date.now() - started;
    if (aborted) throw new DelegationError("Codex \u8C03\u7528\u5DF2\u53D6\u6D88\u3002");
    if (timedOut) throw new DelegationError(`Codex \u8C03\u7528\u8D85\u65F6\uFF08${options.timeoutSec} \u79D2\uFF09\u3002`);
    if (exit.code !== 0) {
      const raw = `${tail(stderr)} ${tail(stdout)}`;
      const loginHint = /not logged in|please log in|codex login|auth(?:entication)? (?:required|failed)|401/i.test(raw) ? " \u8BF7\u5148\u5728\u672C\u673A\u7EC8\u7AEF\u8FD0\u884C `codex login` \u5B8C\u6210\u767B\u5F55\u540E\u518D\u8BD5\u3002" : "";
      throw new DelegationError(
        `Codex CLI \u9000\u51FA\u7801 ${String(exit.code)}${exit.signal !== null ? ` (${exit.signal})` : ""}\uFF1A${tail(stderr) || tail(stdout) || "\u6CA1\u6709\u8F93\u51FA"}${loginHint}`
      );
    }
    let fileText;
    try {
      if (existsSync(outputFile)) fileText = readFileSync(outputFile, "utf8");
    } catch {
    }
    const parsed = parseCodexJsonl(stdout);
    const text = fileText !== void 0 && fileText.trim().length > 0 ? fileText : parsed.agentText ?? "";
    if (text.trim().length === 0) {
      throw new DelegationError(
        `Codex CLI \u5DF2\u7ED3\u675F\u4F46\u6CA1\u6709\u8FD4\u56DE\u6700\u7EC8\u56DE\u7B54\u3002${parsed.errorText !== void 0 ? ` ${parsed.errorText}` : ""}${stderr.trim().length > 0 ? ` ${tail(stderr)}` : ""}`
      );
    }
    const limited = truncate(text, options.maxResultChars ?? 12e3);
    return { text: limited.text, truncated: limited.truncated, exitCode: exit.code, durationMs };
  } finally {
    if (timer !== void 0) clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    if (child !== void 0 && child.exitCode === null && !child.killed) killTree(child);
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
    }
  }
}

// src/muse-run.ts
import { execFileSync as execFileSync2 } from "child_process";
import { existsSync as existsSync2, readdirSync, readFileSync as readFileSync2 } from "fs";
import { homedir } from "os";
import { basename, dirname as dirname2, join as join2 } from "path";
function truncate2(text, max) {
  if (text.length <= max) return { text, truncated: false };
  return { text: `${text.slice(0, Math.max(0, max - 1))}\u2026`, truncated: true };
}
function describeFailure(value) {
  try {
    return JSON.stringify(value).slice(0, 500);
  } catch {
    return String(value);
  }
}
function whereCandidates2(name2) {
  try {
    const tool = process.platform === "win32" ? "where.exe" : "which";
    const output = execFileSync2(tool, [name2], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true
    });
    return output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  } catch {
    return [];
  }
}
function nativeBinaryFromShim(shimPath) {
  if (process.platform !== "win32") return void 0;
  const dir = dirname2(shimPath);
  try {
    const version = readFileSync2(join2(dir, ".muse-version"), "utf8").trim();
    if (/^[0-9A-Za-z._-]+$/.test(version)) {
      const exact = join2(dir, `muse-bin-${version}.exe`);
      if (existsSync2(exact)) return exact;
    }
  } catch {
  }
  try {
    const candidates = readdirSync(dir).filter((name2) => /^muse-bin-.*\.exe$/i.test(name2)).sort();
    const latest = candidates[candidates.length - 1];
    if (latest !== void 0) return join2(dir, latest);
  } catch {
  }
  return void 0;
}
function isShim(fileName) {
  return /\.(?:cmd|bat|ps1)$/i.test(fileName);
}
function resolveMuseBinary(command) {
  const configured = (command ?? "").trim();
  const fromCandidate = (candidate, allowMissingPath) => {
    if (isShim(basename(candidate))) {
      return nativeBinaryFromShim(candidate) ?? (existsSync2(candidate) || allowMissingPath ? candidate : void 0);
    }
    if (existsSync2(candidate) || allowMissingPath) return candidate;
    return void 0;
  };
  if (configured.length > 0) {
    if (configured.includes("/") || configured.includes("\\") || existsSync2(configured)) {
      return fromCandidate(configured, true);
    }
    const found = whereCandidates2(configured);
    if (found.length > 0) {
      for (const candidate of found) {
        const resolved = fromCandidate(candidate, false);
        if (resolved !== void 0) return resolved;
      }
      return found[0];
    }
    return configured;
  }
  for (const name2 of ["muse.exe", "muse.cmd", "muse.bat", "muse"]) {
    for (const candidate of whereCandidates2(name2)) {
      const resolved = fromCandidate(candidate, false);
      if (resolved !== void 0) return resolved;
    }
  }
  const installDirs = [
    process.env.LOCALAPPDATA !== void 0 ? join2(process.env.LOCALAPPDATA, "Programs", "muse") : void 0,
    join2(homedir(), ".local", "bin")
  ];
  for (const dir of installDirs) {
    if (dir === void 0) continue;
    for (const shimName of ["muse.cmd", "muse.exe", "muse"]) {
      const candidate = join2(dir, shimName);
      if (!existsSync2(candidate)) continue;
      const resolved = fromCandidate(candidate, false);
      if (resolved !== void 0) return resolved;
    }
  }
  return void 0;
}
async function runMuse(options) {
  if (options.signal?.aborted === true) throw new DelegationError("Muse \u8C03\u7528\u5728\u542F\u52A8\u524D\u5DF2\u88AB\u53D6\u6D88\u3002");
  const started = Date.now();
  let spawnMuse = options.spawnMuse;
  if (spawnMuse === void 0) {
    try {
      const sdk = await import("@muse-code/sdk");
      spawnMuse = (sdkOptions) => sdk.MuseClient.spawn(sdkOptions);
    } catch (error) {
      throw new DelegationError(`\u65E0\u6CD5\u52A0\u8F7D @muse-code/sdk\uFF1A${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const signals = [];
  if (options.signal !== void 0) signals.push(options.signal);
  const timeoutMs = options.timeoutSec === void 0 || options.timeoutSec <= 0 ? 0 : options.timeoutSec * 1e3;
  if (timeoutMs > 0) signals.push(AbortSignal.timeout(timeoutMs));
  const signal = signals.length === 0 ? void 0 : signals.length === 1 ? signals[0] : AbortSignal.any(signals);
  let stderr = "";
  let client;
  const resolvedBinary = (options.resolveBinary ?? resolveMuseBinary)(options.command);
  try {
    client = await spawnMuse({
      ...resolvedBinary !== void 0 ? { museBin: resolvedBinary } : {},
      args: ["serve"],
      cwd: options.cwd,
      env: { ...process.env, ...options.env ?? {} },
      clientInfo: { name: "dsh_agent_delegation", version: "0.1.0" },
      ...signal === void 0 ? {} : { signal },
      onStderr: (chunk) => {
        stderr = `${stderr}${chunk}`.slice(-4e3);
      }
    });
    const session = await client.startSession({
      workspaceRoot: options.cwd,
      ...options.approvalMode === void 0 ? {} : { approvalMode: options.approvalMode }
    });
    const result = await session.run(options.prompt, signal === void 0 ? {} : { signal });
    const outcome = result.outcome;
    const params = outcome?.kind === "completed" ? outcome.params : void 0;
    if (params?.terminal === "failed") {
      const detail = typeof params.error?.message === "string" ? params.error.message : describeFailure(outcome);
      const loginHint = /not logged in|authRequired|run \/login|no credential/i.test(detail) ? " \u8BF7\u5148\u5728\u672C\u673A\u7EC8\u7AEF\u8FD0\u884C `muse login` \u5B8C\u6210 Meta \u8D26\u53F7\u767B\u5F55\uFF08\u6D4F\u89C8\u5668\u91CC\u786E\u8BA4\u4E00\u6B21\uFF09\uFF0C\u767B\u5F55\u540E\u518D\u8BD5\u3002" : "";
      throw new DelegationError(`Muse \u56DE\u5408\u5931\u8D25\uFF1A${detail}${loginHint}`);
    }
    const text = result.finalText;
    if (text === void 0 || text.trim().length === 0) {
      throw new DelegationError(
        `Muse \u56DE\u5408\u7ED3\u675F\u4F46\u6CA1\u6709\u8FD4\u56DE\u6700\u7EC8\u56DE\u7B54\uFF08${describeFailure(outcome)}\uFF09\u3002${stderr.trim().length > 0 ? ` stderr: ${stderr.trim().slice(-800)}` : ""}`
      );
    }
    const limited = truncate2(text, options.maxResultChars ?? 12e3);
    return { text: limited.text, truncated: limited.truncated, durationMs: Date.now() - started };
  } catch (error) {
    if (error instanceof DelegationError) throw error;
    const aborted = signal?.aborted === true;
    if (aborted) {
      const reason = signal.reason;
      const message = reason instanceof Error ? reason.message : String(reason);
      throw new DelegationError(`Muse \u8C03\u7528\u5DF2\u53D6\u6D88\u6216\u8D85\u65F6\uFF1A${message}`);
    }
    const detail = error instanceof Error ? error.message : String(error);
    const hint = /muse.*(?:not found|ENOENT|discovery)|MuseHostDiscoveryError|no muse host found/i.test(detail) ? "\u627E\u4E0D\u5230 Muse CLI\u3002\u8BF7\u786E\u8BA4\u5DF2\u5B89\u88C5 Meta Muse Code CLI \u5E76\u767B\u5F55\uFF08muse\uFF09\uFF0C\u6216\u5728\u63D2\u4EF6\u8BBE\u7F6E\u4E2D\u586B\u5199 museCommand \u5B8C\u6574\u8DEF\u5F84\u3002" : "";
    throw new DelegationError(`${hint}${detail}${stderr.trim().length > 0 ? ` | stderr: ${stderr.trim().slice(-800)}` : ""}`);
  } finally {
    if (client !== void 0) {
      try {
        await client.close();
      } catch {
      }
    }
  }
}

// src/index.ts
var name = "agent-delegation";
var inject = ["tools"];
var DEFAULTS = DEFAULT_CONFIG;
var TEXT_OUTPUT = {
  schema: { type: "string" },
  render: (_args, value) => [{ type: "text", text: value }]
};
async function resolveCallerCwd(ctx, exec) {
  const wd = ctx.get?.("workingDirectory");
  if (wd !== void 0 && typeof wd.ensure === "function" && exec.agent !== void 0) {
    try {
      const cwd = await wd.ensure(exec.agent, exec.signal);
      if (typeof cwd === "string" && cwd.length > 0) return cwd;
    } catch {
    }
  }
  return process.cwd();
}
function formatResult(agent, result) {
  const suffix = result.truncated ? `

[\u7ED3\u679C\u5DF2\u622A\u65AD\uFF1A\u4EC5\u8FD4\u56DE\u524D ${result.text.length} \u4E2A\u5B57\u7B26\u3002\u8BF7\u8BA9 ${agent} \u628A\u5B8C\u6574\u7ED3\u679C\u5199\u5165\u5DE5\u4F5C\u533A\u6587\u4EF6\u540E\u518D\u5F15\u7528\u3002]` : "";
  return `${result.text}${suffix}

\u2014 ${agent} \u59D4\u6D3E\u5B8C\u6210\uFF08${(result.durationMs / 1e3).toFixed(1)}s\uFF09`;
}
function registerTool(ctx, definition) {
  const register = () => ctx.tools.register(definition);
  const effect = ctx.effect;
  if (typeof effect === "function") effect(register);
  else register();
}
function apply(ctx, config = DEFAULTS) {
  const settings = { ...DEFAULTS, ...config ?? {} };
  const timeoutSec = Number.isFinite(settings.timeoutSec) && settings.timeoutSec > 0 ? settings.timeoutSec : 0;
  const maxResultChars = settings.maxResultChars > 0 ? settings.maxResultChars : 12e3;
  if (settings.codexEnabled) {
    registerTool(ctx, defineTool({
      name: "codex_delegate",
      description: "Delegate a self-contained task to the local OpenAI Codex CLI (official `codex exec` mode) and get back its final answer. Codex runs as a fresh, isolated session in the current workspace with its own native config/login, tools and sandbox; it can read and edit workspace files (default sandbox: workspace-write). It does NOT see this conversation, so include every needed detail, file path and acceptance criterion in `prompt`. One-shot: no follow-up messages or resume. Useful for independent implementation, code review, debugging, research, or a second opinion from a different model family. Codex may run for several minutes; call independent delegations in parallel.",
      parameters: {
        prompt: {
          type: "string",
          required: true,
          description: "Complete, self-contained task prompt for Codex. It cannot see the DSH conversation; restate all needed context."
        }
      },
      output: TEXT_OUTPUT,
      ...timeoutSec > 0 ? { timeoutMs: timeoutSec * 1e3 + 5e3 } : {},
      execute: async (args, exec) => {
        const cwd = await resolveCallerCwd(ctx, exec);
        ctx.logger?.info?.(`agent-delegation: codex_delegate started in ${cwd} (${args.prompt.length} chars)`);
        const result = await runCodex({
          prompt: args.prompt,
          cwd,
          ...settings.codexCommand.trim().length > 0 ? { command: settings.codexCommand.trim() } : {},
          ...settings.codexModel.trim().length > 0 ? { model: settings.codexModel.trim() } : {},
          sandbox: settings.codexSandbox,
          timeoutSec,
          maxResultChars,
          signal: exec.signal
        });
        ctx.logger?.info?.(`agent-delegation: codex_delegate finished in ${result.durationMs}ms`);
        return formatResult("Codex", result);
      }
    }));
  }
  if (settings.museEnabled) {
    registerTool(ctx, defineTool({
      name: "muse_delegate",
      description: "Delegate a self-contained task to the local Meta Muse Code agent (official @muse-code/sdk over the Muse Session Protocol) and get back its final answer. Muse starts a fresh session in the current workspace using the installed `muse` CLI and its native login/config. It does NOT see this conversation, so include every needed detail, file path and acceptance criterion in `prompt`. One-shot: no follow-up messages or resume. Useful for independent implementation, code review, debugging, research, or a second opinion from a different model family. Muse may run for several minutes; call independent delegations in parallel.",
      parameters: {
        prompt: {
          type: "string",
          required: true,
          description: "Complete, self-contained task prompt for Muse. It cannot see the DSH conversation; restate all needed context."
        }
      },
      output: TEXT_OUTPUT,
      ...timeoutSec > 0 ? { timeoutMs: timeoutSec * 1e3 + 5e3 } : {},
      execute: async (args, exec) => {
        const cwd = await resolveCallerCwd(ctx, exec);
        ctx.logger?.info?.(`agent-delegation: muse_delegate started in ${cwd} (${args.prompt.length} chars)`);
        const result = await runMuse({
          prompt: args.prompt,
          cwd,
          ...settings.museCommand.trim().length > 0 ? { command: settings.museCommand.trim() } : {},
          approvalMode: settings.museApprovalMode,
          timeoutSec,
          maxResultChars,
          signal: exec.signal
        });
        ctx.logger?.info?.(`agent-delegation: muse_delegate finished in ${result.durationMs}ms`);
        return formatResult("Muse", result);
      }
    }));
  }
}
export {
  Config,
  DEFAULT_CONFIG,
  DelegationError,
  apply,
  buildCodexExecArgs,
  inject,
  launchForCodexCandidate,
  name,
  parseCodexJsonl,
  resolveCodexLaunch,
  resolveMuseBinary,
  runCodex,
  runMuse
};
//# sourceMappingURL=index.js.map