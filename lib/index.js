// src/index.ts
import { defineTool } from "@deepseek-ai/dsh-tools";

// src/config.ts
import Schema from "@deepseek-ai/schemastery";
var CODEX_SANDBOX_MODES = ["read-only", "workspace-write", "danger-full-access"];
var MUSE_APPROVAL_MODES = ["allowAll", "promptUnmatched", "onRequest", "denyUnmatched"];
var CODEX_APPROVAL_POLICIES = ["on-request", "untrusted", "never"];
var Config = Schema.object({
  codexEnabled: Schema.boolean().default(true).description("Enable the Codex agent in the Agent \u4F1A\u8BDD page and expose the codex_delegate tool (OpenAI Codex CLI must be installed and logged in)."),
  codexCommand: Schema.string().default("").description("Path to the codex executable. Empty = resolve `codex` on PATH."),
  codexModel: Schema.string().default("").description("Default Codex model for the chat page (and optional --model for codex_delegate). Empty = use Codex default."),
  codexSandbox: Schema.union([...CODEX_SANDBOX_MODES]).default("workspace-write").description("Codex sandbox mode: default for new chat threads and passed to codex exec --sandbox."),
  defaultWorkspace: Schema.string().default("").description("Default workspace directory for the Codex and Muse chat pages. Empty = use the current DSH working directory, then the most recent registered DSH workspace. The workspace chosen in the \u65B0\u5EFA\u4F1A\u8BDD dialog overrides this and is remembered per agent."),
  codexApprovalPolicy: Schema.union([...CODEX_APPROVAL_POLICIES]).default("on-request").description("Default Codex approval policy for new chat threads (on-request asks when needed; never disables prompts; untrusted is stricter)."),
  museEnabled: Schema.boolean().default(true).description("Enable the Muse agent in the Agent \u4F1A\u8BDD page and expose the muse_delegate tool (Meta Muse Code CLI must be installed and logged in)."),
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
  defaultWorkspace: "",
  codexApprovalPolicy: "on-request",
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
    const exit = await new Promise((resolve3, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve3({ code, signal }));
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
      return nativeBinaryFromShim(candidate);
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

// src/codex-chat.ts
import { existsSync as existsSync3, mkdirSync, readFileSync as readFileSync3, renameSync, statSync, writeFileSync } from "fs";
import { homedir as homedir2 } from "os";
import { dirname as dirname3, join as join3, resolve } from "path";

// src/codex-appserver.ts
import { spawn as spawn2 } from "child_process";
var CodexAppServerClient = class {
  options;
  child;
  nextId = 1;
  pending = /* @__PURE__ */ new Map();
  buffer = "";
  started = false;
  startPromise;
  closing = false;
  exited = false;
  stderrTail = "";
  constructor(options) {
    this.options = options;
  }
  get running() {
    return this.started && !this.closing && !this.exited;
  }
  log(level, message) {
    this.options.logger?.[level]?.("agent-delegation: " + message);
  }
  write(payload) {
    const stdin = this.child?.stdin;
    if (stdin === void 0 || stdin === null || stdin.destroyed || !stdin.writable) {
      throw new Error("Codex app-server \u8FDE\u63A5\u5DF2\u5173\u95ED");
    }
    stdin.write(`${JSON.stringify(payload)}
`);
  }
  /** Spawn the server, perform the initialize handshake, and return when ready. */
  async start() {
    if (this.started && this.running) return;
    if (this.startPromise !== void 0) return this.startPromise;
    this.startPromise = this.startInternal().finally(() => {
      this.startPromise = void 0;
    });
    return this.startPromise;
  }
  async startInternal() {
    if (this.closing) throw new Error("Codex app-server \u5DF2\u5173\u95ED");
    this.exited = false;
    const launch = resolveCodexLaunch(this.options.command);
    if (launch === void 0) {
      throw new Error(
        "\u627E\u4E0D\u5230 Codex CLI\u3002\u8BF7\u786E\u8BA4\u5DF2\u5B89\u88C5 OpenAI Codex CLI \u5E76\u767B\u5F55\uFF08codex login\uFF09\uFF0C\u6216\u5728\u63D2\u4EF6\u8BBE\u7F6E\u4E2D\u586B\u5199 codexCommand \u5B8C\u6574\u8DEF\u5F84\u3002"
      );
    }
    const args = [...launch.prefixArgs, "app-server"];
    this.log("info", `starting codex app-server (${launch.source})`);
    const child = spawn2(
      launch.shell === true ? `"${launch.executable.replace(/"/g, '\\"')}"` : launch.executable,
      launch.shell === true ? args.map((arg) => `"${arg.replace(/"/g, '\\"')}"`) : args,
      {
        env: {
          ...process.env,
          ...this.options.env ?? {},
          ...launch.executable === process.execPath ? { ELECTRON_RUN_AS_NODE: "1" } : {}
        },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        ...launch.shell === true ? { shell: true } : {}
      }
    );
    this.child = child;
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      this.buffer += chunk;
      let index;
      while ((index = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, index).trim();
        this.buffer = this.buffer.slice(index + 1);
        if (line.length > 0) this.handleLine(line);
      }
    });
    child.stderr?.on("data", (chunk) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-8e3);
      this.options.onStderr?.(chunk);
    });
    child.on("error", (error) => {
      this.handleExit(`Codex app-server \u542F\u52A8\u5931\u8D25\uFF1A${error.message}`);
    });
    child.on("exit", (code, signal) => {
      if (!this.closing) {
        const detail = this.stderrTail.trim().split(/\r?\n/).slice(-6).join(" | ");
        this.handleExit(`Codex app-server \u5DF2\u9000\u51FA\uFF08${String(code)}${signal !== null ? `, ${signal}` : ""}\uFF09${detail.length > 0 ? `\uFF1A${detail}` : ""}`);
      }
    });
    try {
      await this.request("initialize", {
        clientInfo: { name: "dsh_agent_delegation", title: "DSH Agent Delegation", version: "0.3.5" },
        capabilities: { experimentalApi: true }
      }, 3e4);
      if (this.closing || this.exited) throw new Error("Codex app-server \u5728\u521D\u59CB\u5316\u65F6\u9000\u51FA");
      this.notify("initialized", {});
      this.started = true;
    } catch (error) {
      this.closing = true;
      try {
        this.child?.kill();
      } catch {
      }
      this.closing = false;
      throw error;
    }
  }
  handleExit(reason) {
    if (this.exited) return;
    this.exited = true;
    this.started = false;
    for (const pending of this.pending.values()) {
      if (pending.timer !== void 0) clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this.pending.clear();
    if (!this.closing) this.options.onExit?.(reason);
  }
  handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof message !== "object" || message === null) return;
    const record = message;
    if (typeof record.id === "number" && (typeof record.result !== "undefined" || typeof record.error !== "undefined" || "method" in record === false)) {
      const pending = this.pending.get(record.id);
      if (pending === void 0) return;
      this.pending.delete(record.id);
      if (pending.timer !== void 0) clearTimeout(pending.timer);
      if (record.error !== void 0) {
        const errorRecord = record.error;
        const detail = typeof errorRecord?.message === "string" ? errorRecord.message : JSON.stringify(record.error);
        pending.reject(new Error(`Codex app-server ${pending.method} \u5931\u8D25\uFF1A${detail}`));
      } else {
        pending.resolve(record.result);
      }
      return;
    }
    if (typeof record.method !== "string") return;
    if (typeof record.id === "number" || typeof record.id === "string") {
      this.options.onServerRequest({
        id: record.id,
        method: record.method,
        ...typeof record.params === "object" && record.params !== null ? { params: record.params } : {}
      });
      return;
    }
    this.options.onNotification({
      method: record.method,
      ...typeof record.params === "object" && record.params !== null ? { params: record.params } : {}
    });
  }
  request(method, params = {}, timeoutMs = 3e4) {
    if (this.closing) return Promise.reject(new Error("Codex app-server \u5DF2\u5173\u95ED"));
    const id = this.nextId++;
    return new Promise((resolve3, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex app-server ${method} \u8D85\u65F6\uFF08${Math.round(timeoutMs / 1e3)}s\uFF09`));
      }, timeoutMs) : void 0;
      timer?.unref?.();
      this.pending.set(id, { method, resolve: resolve3, reject, timer });
      try {
        this.write({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        this.pending.delete(id);
        if (timer !== void 0) clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  notify(method, params = {}) {
    if (this.closing) return;
    this.write({ jsonrpc: "2.0", method, params });
  }
  respond(id, result) {
    if (this.closing) return;
    this.write({ jsonrpc: "2.0", id, result });
  }
  respondError(id, code, message) {
    if (this.closing) return;
    this.write({ jsonrpc: "2.0", id, error: { code, message } });
  }
  async close() {
    if (this.closing) return;
    this.closing = true;
    const child = this.child;
    this.child = void 0;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const entry of pending) {
      if (entry.timer !== void 0) clearTimeout(entry.timer);
      entry.reject(new Error("Codex app-server \u8FDE\u63A5\u5DF2\u5173\u95ED"));
    }
    if (child === void 0 || this.exited) return;
    await new Promise((resolve3) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve3();
      };
      child.once("exit", done);
      try {
        child.stdin?.end();
      } catch {
      }
      const hard = setTimeout(() => {
        try {
          child.kill();
        } catch {
        }
        done();
      }, 2e3);
      hard.unref?.();
      setTimeout(done, 3e3).unref?.();
    });
  }
};

// src/codex-chat.ts
var DEFAULT_APPROVAL = "on-request";
var DEFAULT_SANDBOX = "workspace-write";
var MAX_WARNINGS = 30;
function describe(error) {
  return error instanceof Error ? error.message : String(error);
}
function asRecord(value) {
  return typeof value === "object" && value !== null ? value : void 0;
}
function asString(value) {
  return typeof value === "string" ? value : void 0;
}
function asNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : void 0;
}
function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
function normalizeWorkspace(value) {
  if (typeof value !== "string") return void 0;
  const trimmed = value.trim();
  if (trimmed.length === 0) return void 0;
  try {
    return resolve(trimmed);
  } catch {
    return void 0;
  }
}
function sandboxPolicyFor(mode, cwd) {
  if (mode === "danger-full-access") return { type: "dangerFullAccess" };
  if (mode === "read-only") return { type: "readOnly", networkAccess: false };
  return {
    type: "workspaceWrite",
    writableRoots: [cwd],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false
  };
}
function decisionLabel(decision) {
  if (typeof decision === "string") {
    switch (decision) {
      case "accept":
        return "\u5141\u8BB8\u4E00\u6B21";
      case "acceptForSession":
        return "\u672C\u4F1A\u8BDD\u59CB\u7EC8\u5141\u8BB8";
      case "decline":
        return "\u62D2\u7EDD";
      case "cancel":
        return "\u53D6\u6D88\u672C\u56DE\u5408";
      default:
        return decision;
    }
  }
  const record = asRecord(decision);
  if (record !== void 0 && record.acceptWithExecpolicyAmendment !== void 0) return "\u59CB\u7EC8\u5141\u8BB8\u8FD9\u7C7B\u547D\u4EE4";
  if (record !== void 0 && record.applyNetworkPolicyAmendment !== void 0) return "\u5141\u8BB8\u6B64\u7F51\u7EDC\u7B56\u7565";
  return "\u5141\u8BB8";
}
function approvalChoices(method, params) {
  const available = Array.isArray(params.availableDecisions) ? params.availableDecisions : void 0;
  const raw = available !== void 0 && available.length > 0 ? available : ["accept", "acceptForSession", "decline", "cancel"];
  const choices = [];
  const seen = /* @__PURE__ */ new Set();
  for (const decision of raw) {
    let id;
    if (typeof decision === "string") id = decision;
    else if (asRecord(decision)?.acceptWithExecpolicyAmendment !== void 0) id = "acceptWithExecpolicyAmendment";
    else if (asRecord(decision)?.applyNetworkPolicyAmendment !== void 0) id = "applyNetworkPolicyAmendment";
    else continue;
    if (seen.has(id)) continue;
    seen.add(id);
    choices.push({ id, label: decisionLabel(decision), decision });
  }
  if (choices.length === 0) {
    for (const decision of ["accept", "decline"]) choices.push({ id: decision, label: decisionLabel(decision), decision });
  }
  if (!choices.some((choice) => choice.id === "decline")) {
    choices.push({ id: "decline", label: decisionLabel("decline"), decision: "decline" });
  }
  return choices;
}
function approvalView(request) {
  const params = request.params ?? {};
  const isCommand = request.method === "item/commandExecution/requestApproval";
  const isFile = request.method === "item/fileChange/requestApproval";
  if (!isCommand && !isFile) return void 0;
  const choices = approvalChoices(request.method, params);
  const id = String(request.id);
  return {
    id,
    method: request.method,
    kind: isCommand ? "command" : "fileChange",
    threadId: asString(params.threadId) ?? "",
    turnId: asString(params.turnId) ?? "",
    itemId: asString(params.itemId) ?? "",
    title: isCommand ? "Codex \u8BF7\u6C42\u6267\u884C\u547D\u4EE4" : "Codex \u8BF7\u6C42\u4FEE\u6539\u6587\u4EF6",
    ...asString(params.command) !== void 0 ? { command: asString(params.command) } : {},
    ...asString(params.cwd) !== void 0 ? { cwd: asString(params.cwd) } : {},
    ...asString(params.reason) !== void 0 ? { reason: asString(params.reason) } : {},
    ...asString(params.grantRoot) !== void 0 ? { grantRoot: asString(params.grantRoot) } : {},
    choices,
    createdAt: Date.now()
  };
}
function threadStatusLabel(status) {
  if (typeof status === "string") return status;
  const record = asRecord(status);
  if (record === void 0) return "idle";
  if (record.type === "active") return "active";
  if (record.type === "systemError") return "systemError";
  if (record.type === "notLoaded") return "notLoaded";
  return "idle";
}
function summarizeThread(thread) {
  return {
    id: asString(thread.id) ?? "",
    name: asString(thread.name) ?? "",
    preview: asString(thread.preview) ?? "",
    model: asString(thread.model) ?? null,
    updatedAt: asNumber(thread.updatedAt) ?? 0,
    status: threadStatusLabel(thread.status)
  };
}
function normalizeTurn(turn) {
  const errorRecord = asRecord(turn.error);
  const errorMessage = asString(errorRecord?.message);
  return {
    id: asString(turn.id) ?? "",
    status: asString(turn.status) ?? "inProgress",
    error: errorMessage ?? null,
    items: Array.isArray(turn.items) ? turn.items.map((item) => asRecord(item) ?? {}) : []
  };
}
function normalizeThreadView(thread) {
  if (thread === null) return null;
  return {
    id: asString(thread.id) ?? "",
    name: asString(thread.name) ?? "",
    preview: asString(thread.preview) ?? "",
    model: asString(thread.model) ?? null,
    effort: asString(thread.reasoningEffort) ?? null,
    cwd: asString(thread.cwd) ?? null
  };
}
function capText(text, max) {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.6);
  const tail2 = max - head;
  return `${text.slice(0, head)}
\u2026\uFF08\u5DF2\u622A\u65AD ${text.length - max} \u5B57\u7B26\uFF09\u2026
${text.slice(-tail2)}`;
}
function trimItem(item) {
  const copy = { ...item };
  const type = item.type;
  if (type === "agentMessage" && typeof item.text === "string" && item.text.length > 2e5) {
    copy.text = capText(item.text, 2e5);
  }
  if (type === "reasoning") {
    const summary = Array.isArray(item.summary) ? item.summary.map((entry) => typeof entry === "string" ? capText(entry, 16e3) : entry) : item.summary;
    const content = Array.isArray(item.content) ? item.content.map((entry) => typeof entry === "string" ? capText(entry, 16e3) : entry) : item.content;
    copy.summary = summary;
    copy.content = content;
  }
  if (type === "commandExecution" && typeof item.aggregatedOutput === "string" && item.aggregatedOutput.length > 32e3) {
    copy.aggregatedOutput = capText(item.aggregatedOutput, 32e3);
  }
  if (type === "fileChange" && Array.isArray(item.changes)) {
    copy.changes = item.changes.map((change) => {
      const record = asRecord(change);
      if (record === void 0) return change;
      return typeof record.diff === "string" && record.diff.length > 24e3 ? { ...record, diff: capText(record.diff, 24e3) } : { ...record };
    });
  }
  return copy;
}
function defaultStateFile() {
  return join3(homedir2(), ".dsh", "agent-delegation-codex.json");
}
var CodexChatService = class {
  options;
  client;
  stateFile;
  broadcastMs;
  listeners = /* @__PURE__ */ new Set();
  approvals = /* @__PURE__ */ new Map();
  suppressedThreads = /* @__PURE__ */ new Set();
  state;
  revision = 0;
  ensurePromise;
  refreshAfterTurnTimer;
  broadcastTimer;
  lastBroadcastAt = 0;
  activeTurnId;
  disposed = false;
  restoreAttempted = false;
  now;
  constructor(options = {}) {
    this.options = options;
    this.now = () => Date.now();
    this.stateFile = options.stateFile ?? defaultStateFile();
    this.broadcastMs = options.broadcastMs ?? 80;
    this.client = new CodexAppServerClient({
      ...options.codexCommand !== void 0 && options.codexCommand.trim().length > 0 ? { command: options.codexCommand.trim() } : {},
      ...options.logger === void 0 ? {} : { logger: options.logger },
      onNotification: (notification) => this.handleNotification(notification),
      onServerRequest: (request) => this.handleServerRequest(request),
      onExit: (reason) => this.handleExit(reason)
    });
    this.state = this.initialState();
    this.loadPersisted();
  }
  // ── public API ────────────────────────────────────────────────────────────
  getSnapshot() {
    return {
      revision: this.revision,
      phase: this.state.phase,
      ready: this.state.ready,
      busy: this.state.busy,
      error: this.state.error,
      settings: { ...this.state.settings },
      models: this.state.models,
      account: this.state.account,
      rateLimits: this.state.rateLimits,
      rateLimitError: this.state.rateLimitError,
      threads: this.state.threads,
      activeThreadId: this.state.activeThreadId,
      thread: this.state.thread,
      turns: this.state.turns.map((turn) => ({ ...turn, items: turn.items.map(trimItem) })),
      approvals: [...this.approvals.values()].map(({ rawId: _rawId, ...view }) => view),
      plan: this.state.plan,
      tokenUsage: this.state.tokenUsage,
      warnings: this.state.warnings,
      updatedAt: this.now()
    };
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  /** Start the app-server and load account, models, threads (idempotent). */
  async ensureReady() {
    if (this.disposed) throw new Error("Codex \u670D\u52A1\u5DF2\u5173\u95ED");
    if (this.state.ready && this.client.running) return;
    if (this.ensurePromise !== void 0) return this.ensurePromise;
    this.ensurePromise = this.ensureReadyInternal().finally(() => {
      this.ensurePromise = void 0;
    });
    return this.ensurePromise;
  }
  async ensureReadyInternal() {
    this.state.phase = "starting";
    this.state.error = null;
    this.touch(true);
    try {
      await this.client.start();
      await Promise.allSettled([
        this.refreshAccountInternal(),
        this.loadModelsInternal(),
        this.loadThreadsInternal()
      ]);
      this.reconcileSettings();
      if (!this.restoreAttempted) {
        this.restoreAttempted = true;
        if (this.state.activeThreadId !== null) {
          try {
            await this.resumeThreadInternal(this.state.activeThreadId);
          } catch (error) {
            this.pushWarning(`\u65E0\u6CD5\u6062\u590D\u4E0A\u6B21\u7684 Codex \u4F1A\u8BDD\uFF1A${describe(error)}`);
            this.clearActiveThread();
            this.persist();
          }
        }
      }
      this.state.phase = "ready";
      this.state.ready = true;
      this.state.error = null;
      this.touch(true);
    } catch (error) {
      this.state.phase = "error";
      this.state.ready = false;
      this.state.error = describe(error);
      this.touch(true);
      throw error;
    }
  }
  async refresh() {
    await this.ensureReady();
    await Promise.allSettled([
      this.refreshAccountInternal(),
      this.loadModelsInternal(),
      this.loadThreadsInternal()
    ]);
    this.reconcileSettings();
    this.touch(true);
    return this.getSnapshot();
  }
  async saveSettings(patch) {
    if (patch.workspace !== void 0) {
      const workspace = normalizeWorkspace(patch.workspace);
      if (workspace === void 0 || !isDirectory(workspace)) {
        throw new Error("\u5DE5\u4F5C\u76EE\u5F55\u4E0D\u5B58\u5728\u6216\u4E0D\u662F\u6587\u4EF6\u5939");
      }
      if (workspace !== this.state.settings.workspace) {
        if (this.state.busy) throw new Error("\u5F53\u524D\u56DE\u5408\u6B63\u5728\u8FD0\u884C\uFF0C\u8BF7\u7B49\u5F85\u7ED3\u675F\u6216\u5148\u505C\u6B62\u540E\u518D\u5207\u6362\u5DE5\u4F5C\u533A");
        this.state.settings.workspace = workspace;
        this.clearActiveThread();
        this.syncApprovals();
        if (this.state.ready) await this.loadThreadsInternal().catch(() => void 0);
      }
    }
    if (patch.model !== void 0) {
      if (this.state.models.length > 0 && !this.state.models.some((model) => model.id === patch.model)) {
        throw new Error(`\u672A\u77E5\u7684 Codex \u6A21\u578B\uFF1A${patch.model}`);
      }
      if (this.state.settings.model !== patch.model) {
        this.state.settings.model = patch.model;
        this.ensureEffortValid();
      }
    }
    if (patch.effort !== void 0) {
      const allowed = this.currentModel()?.efforts.map((entry) => entry.value) ?? [];
      if (allowed.length > 0 && !allowed.includes(patch.effort)) {
        throw new Error(`\u6A21\u578B ${this.state.settings.model} \u4E0D\u652F\u6301\u63A8\u7406\u5F3A\u5EA6 ${patch.effort}`);
      }
      this.state.settings.effort = patch.effort;
    }
    if (patch.approvalPolicy !== void 0) {
      if (!CODEX_APPROVAL_POLICIES.includes(patch.approvalPolicy)) throw new Error("\u65E0\u6548\u7684\u5BA1\u6279\u7B56\u7565");
      this.state.settings.approvalPolicy = patch.approvalPolicy;
    }
    if (patch.sandbox !== void 0) {
      if (!CODEX_SANDBOX_MODES.includes(patch.sandbox)) throw new Error("\u65E0\u6548\u7684\u6C99\u7BB1\u6A21\u5F0F");
      this.state.settings.sandbox = patch.sandbox;
    }
    this.persist();
    this.touch(true);
    return this.getSnapshot();
  }
  /** Clear the active thread so the next prompt starts a fresh Codex thread. */
  async newThread() {
    if (this.state.busy) throw new Error("\u5F53\u524D\u56DE\u5408\u6B63\u5728\u8FD0\u884C\uFF0C\u8BF7\u7B49\u5F85\u7ED3\u675F\u6216\u5148\u505C\u6B62");
    await this.ensureReady().catch(() => void 0);
    this.clearActiveThread();
    this.syncApprovals();
    this.persist();
    this.touch(true);
    return this.getSnapshot();
  }
  async selectThread(threadId) {
    if (this.state.busy) throw new Error("\u5F53\u524D\u56DE\u5408\u6B63\u5728\u8FD0\u884C\uFF0C\u8BF7\u7B49\u5F85\u7ED3\u675F\u6216\u5148\u505C\u6B62");
    await this.ensureReady();
    const id = threadId.trim();
    if (id.length === 0) throw new Error("\u7F3A\u5C11 threadId");
    await this.resumeThreadInternal(id);
    this.persist();
    this.touch(true);
    return this.getSnapshot();
  }
  async send(text) {
    const prompt = text.trim();
    if (prompt.length === 0) throw new Error("\u8BF7\u8F93\u5165\u8981\u53D1\u9001\u7ED9 Codex \u7684\u5185\u5BB9");
    await this.ensureReady();
    if (this.state.busy) throw new Error("Codex \u6B63\u5728\u56DE\u590D\uFF0C\u8BF7\u7B49\u5F85\u7ED3\u675F\u6216\u70B9\u51FB\u505C\u6B62");
    const settings = this.state.settings;
    if (!this.state.thread || this.state.activeThreadId === null) {
      const started = asRecord(await this.client.request("thread/start", {
        cwd: settings.workspace,
        ...settings.model.length > 0 ? { model: settings.model } : {},
        approvalPolicy: settings.approvalPolicy,
        sandbox: settings.sandbox
      }));
      const thread = asRecord(started?.thread);
      if (thread === void 0) throw new Error("Codex thread/start \u672A\u8FD4\u56DE\u7EBF\u7A0B");
      this.applyThread(thread);
    }
    const threadId = this.state.activeThreadId;
    if (threadId === null) throw new Error("\u6CA1\u6709\u53EF\u7528\u7684 Codex \u7EBF\u7A0B");
    this.state.error = null;
    this.state.plan = null;
    this.state.busy = true;
    this.touch(true);
    try {
      const result = asRecord(await this.client.request("turn/start", {
        threadId,
        input: [{ type: "text", text: prompt, text_elements: [] }],
        ...settings.model.length > 0 ? { model: settings.model } : {},
        ...settings.effort.length > 0 ? { effort: settings.effort } : {},
        approvalPolicy: settings.approvalPolicy,
        sandboxPolicy: sandboxPolicyFor(settings.sandbox, settings.workspace)
      }));
      const turn = asRecord(result?.turn);
      if (turn !== void 0) {
        const normalized = normalizeTurn(turn);
        this.activeTurnId = normalized.id;
        this.upsertTurn(normalized);
      }
      this.touch(true);
      return { threadId, turnId: this.activeTurnId ?? "" };
    } catch (error) {
      this.state.busy = false;
      this.state.error = describe(error);
      this.touch(true);
      throw error;
    }
  }
  async interrupt() {
    const threadId = this.state.activeThreadId;
    const turnId = this.activeTurnId;
    if (threadId === null || turnId === void 0) throw new Error("\u5F53\u524D\u6CA1\u6709\u6B63\u5728\u8FD0\u884C\u7684 Codex \u56DE\u5408");
    await this.client.request("turn/interrupt", { threadId, turnId });
    this.touch(true);
    return this.getSnapshot();
  }
  async answerApproval(id, choiceId) {
    const record = this.approvals.get(String(id));
    if (record === void 0) throw new Error("\u8BE5\u5BA1\u6279\u5DF2\u5904\u7406\u6216\u5DF2\u8FC7\u671F");
    const choice = record.choices.find((entry) => entry.id === choiceId);
    if (choice === void 0) throw new Error("\u65E0\u6548\u7684\u5BA1\u6279\u9009\u9879");
    const result = record.kind === "fileChange" || record.kind === "command" ? { decision: choice.decision } : {};
    this.approvals.delete(String(id));
    try {
      this.client.respond(record.rawId, result);
    } catch (error) {
      this.approvals.set(String(id), record);
      throw error;
    }
    this.touch(true);
    return this.getSnapshot();
  }
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.refreshAfterTurnTimer !== void 0) clearTimeout(this.refreshAfterTurnTimer);
    if (this.broadcastTimer !== void 0) clearTimeout(this.broadcastTimer);
    this.listeners.clear();
    this.approvals.clear();
    await this.client.close();
  }
  // ── state init / persistence ──────────────────────────────────────────────
  initialState() {
    const workspace = this.defaultWorkspace();
    return {
      phase: "idle",
      ready: false,
      busy: false,
      error: null,
      settings: {
        workspace,
        model: (this.options.defaultModel ?? "").trim(),
        effort: "",
        approvalPolicy: this.options.defaultApprovalPolicy ?? DEFAULT_APPROVAL,
        sandbox: this.options.defaultSandbox ?? DEFAULT_SANDBOX
      },
      models: [],
      account: null,
      rateLimits: null,
      rateLimitError: null,
      threads: [],
      activeThreadId: null,
      thread: null,
      turns: [],
      plan: null,
      tokenUsage: null,
      warnings: []
    };
  }
  defaultWorkspace() {
    const configured = normalizeWorkspace(this.options.defaultWorkspace);
    if (configured !== void 0 && isDirectory(configured)) return configured;
    let resolved;
    try {
      resolved = normalizeWorkspace(this.options.resolveWorkspace?.());
    } catch {
    }
    if (resolved !== void 0 && isDirectory(resolved)) return resolved;
    const cwd = normalizeWorkspace(process.cwd());
    if (cwd !== void 0 && isDirectory(cwd)) return cwd;
    return homedir2();
  }
  loadPersisted() {
    let persisted;
    try {
      if (existsSync3(this.stateFile)) {
        const parsed = JSON.parse(readFileSync3(this.stateFile, "utf8"));
        if (parsed !== null && typeof parsed === "object") persisted = parsed;
      }
    } catch (error) {
      this.pushWarning(`\u8BFB\u53D6\u8BBE\u7F6E\u5931\u8D25\uFF1A${describe(error)}`);
    }
    if (persisted === void 0) return;
    const saved = asRecord(persisted.settings) ?? {};
    const savedWorkspace = normalizeWorkspace(saved.workspace);
    if (savedWorkspace !== void 0 && isDirectory(savedWorkspace)) this.state.settings.workspace = savedWorkspace;
    if (typeof saved.model === "string") this.state.settings.model = saved.model;
    if (typeof saved.effort === "string") this.state.settings.effort = saved.effort;
    if (typeof saved.approvalPolicy === "string" && CODEX_APPROVAL_POLICIES.includes(saved.approvalPolicy)) {
      this.state.settings.approvalPolicy = saved.approvalPolicy;
    }
    if (typeof saved.sandbox === "string" && CODEX_SANDBOX_MODES.includes(saved.sandbox)) {
      this.state.settings.sandbox = saved.sandbox;
    }
    if (typeof persisted.threadId === "string" && persisted.threadId.length > 0 && persisted.threadWorkspace === this.state.settings.workspace) {
      this.state.activeThreadId = persisted.threadId;
    }
  }
  persist() {
    try {
      mkdirSync(dirname3(this.stateFile), { recursive: true });
      const threadId = this.state.activeThreadId;
      const data = {
        version: 1,
        settings: { ...this.state.settings },
        threadId,
        threadWorkspace: threadId !== null ? this.state.settings.workspace : null
      };
      const temp = `${this.stateFile}.tmp`;
      writeFileSync(temp, `${JSON.stringify(data, null, 2)}
`, "utf8");
      renameSync(temp, this.stateFile);
    } catch (error) {
      this.pushWarning(`\u4FDD\u5B58\u8BBE\u7F6E\u5931\u8D25\uFF1A${describe(error)}`);
    }
  }
  // ── data loading ──────────────────────────────────────────────────────────
  async loadModelsInternal() {
    const result = asRecord(await this.client.request("model/list", {}));
    const data = Array.isArray(result?.data) ? result.data : [];
    const models = [];
    for (const raw of data) {
      const record = asRecord(raw);
      if (record === void 0) continue;
      const id = asString(record.id) ?? asString(record.model);
      if (id === void 0) continue;
      const effortsRaw = Array.isArray(record.supportedReasoningEfforts) ? record.supportedReasoningEfforts : [];
      const efforts = effortsRaw.map((entry) => {
        const option = asRecord(entry);
        const value = asString(option?.reasoningEffort) ?? "";
        return { value, label: value, description: asString(option?.description) ?? "" };
      }).filter((entry) => entry.value.length > 0);
      models.push({
        id,
        displayName: asString(record.displayName) ?? id,
        description: asString(record.description) ?? "",
        isDefault: record.isDefault === true,
        defaultEffort: asString(record.defaultReasoningEffort) ?? efforts[0]?.value ?? "",
        efforts
      });
    }
    this.state.models = models;
    this.reconcileSettings();
  }
  currentModel() {
    return this.state.models.find((model) => model.id === this.state.settings.model) ?? this.state.models.find((model) => model.isDefault) ?? this.state.models[0];
  }
  ensureEffortValid() {
    const model = this.currentModel();
    if (model === void 0) return;
    const values = model.efforts.map((entry) => entry.value);
    if (this.state.settings.effort.length === 0 || values.length > 0 && !values.includes(this.state.settings.effort)) {
      this.state.settings.effort = values.includes(model.defaultEffort) ? model.defaultEffort : values[0] ?? "";
    }
  }
  reconcileSettings() {
    if (this.state.models.length === 0) return;
    if (!this.state.models.some((model) => model.id === this.state.settings.model)) {
      const fallback = this.state.models.find((model) => model.isDefault) ?? this.state.models[0];
      this.state.settings.model = fallback.id;
    }
    this.ensureEffortValid();
  }
  async refreshAccountInternal() {
    try {
      const accountResult = asRecord(await this.client.request("account/read", { refreshToken: false }));
      const account = asRecord(accountResult?.account);
      if (account !== void 0) {
        this.state.account = {
          type: asString(account.type) ?? "unknown",
          email: asString(account.email) ?? null,
          planType: asString(account.planType) ?? null,
          workspaceName: asString(account.workspaceName) ?? null
        };
      } else {
        this.state.account = null;
      }
    } catch (error) {
      this.pushWarning(`\u8BFB\u53D6 Codex \u8D26\u53F7\u5931\u8D25\uFF1A${describe(error)}`);
    }
    try {
      const rateResult = asRecord(await this.client.request("account/rateLimits/read", {}));
      const snapshot = asRecord(rateResult?.rateLimits) ?? rateResult;
      this.state.rateLimits = snapshot ?? null;
      this.state.rateLimitError = null;
    } catch (error) {
      this.state.rateLimits = null;
      this.state.rateLimitError = describe(error);
    }
  }
  async loadThreadsInternal() {
    const result = asRecord(await this.client.request("thread/list", {
      limit: 30,
      cwd: this.state.settings.workspace,
      sortKey: "updated_at",
      sortDirection: "desc"
    }));
    const data = Array.isArray(result?.data) ? result.data : [];
    const threads = data.map((raw) => asRecord(raw)).filter((thread) => thread !== void 0).map(summarizeThread).filter((thread) => thread.id.length > 0);
    if (this.state.activeThreadId !== null && this.state.thread !== null) {
      const active = this.state.thread;
      if (!threads.some((thread) => thread.id === active.id)) {
        threads.unshift({
          id: active.id,
          name: active.name,
          preview: active.preview,
          model: active.model,
          updatedAt: Date.now(),
          status: "active"
        });
      }
    }
    this.state.threads = threads;
  }
  async resumeThreadInternal(threadId) {
    const result = asRecord(await this.client.request("thread/resume", { threadId }));
    const thread = asRecord(result?.thread);
    if (thread === void 0) throw new Error("Codex thread/resume \u672A\u8FD4\u56DE\u7EBF\u7A0B");
    this.applyThread(thread);
    this.state.error = null;
  }
  applyThread(thread) {
    this.state.activeThreadId = asString(thread.id) ?? null;
    if (this.state.activeThreadId !== null) this.suppressedThreads.delete(this.state.activeThreadId);
    this.state.thread = normalizeThreadView(thread);
    if (this.state.activeThreadId !== null) {
      const summary = summarizeThread(thread);
      if (summary.id.length > 0) {
        this.state.threads = [summary, ...this.state.threads.filter((entry) => entry.id !== summary.id)];
      }
    }
    this.state.turns = Array.isArray(thread.turns) ? thread.turns.map((raw) => normalizeTurn(asRecord(raw) ?? {})).filter((turn) => turn.id.length > 0) : [];
    this.state.plan = null;
    this.state.tokenUsage = null;
    this.state.busy = false;
    this.activeTurnId = void 0;
    this.syncApprovals();
  }
  clearActiveThread() {
    if (this.state.activeThreadId !== null) this.suppressedThreads.add(this.state.activeThreadId);
    this.state.activeThreadId = null;
    this.state.thread = null;
    this.state.turns = [];
    this.state.plan = null;
    this.state.tokenUsage = null;
    this.state.busy = false;
    this.state.error = null;
    this.activeTurnId = void 0;
    this.approvals.clear();
    if (this.state.ready) this.persist();
  }
  syncApprovals() {
    this.approvals.clear();
  }
  // ── notifications ─────────────────────────────────────────────────────────
  handleNotification(notification) {
    const params = notification.params ?? {};
    const eventThreadId = asString(params.threadId);
    if (eventThreadId !== void 0) {
      if (this.suppressedThreads.has(eventThreadId)) return;
      if (this.state.activeThreadId !== null && eventThreadId !== this.state.activeThreadId) return;
    }
    switch (notification.method) {
      case "thread/started": {
        const thread = asRecord(params.thread);
        if (thread !== void 0) {
          const id = asString(thread.id);
          const threadCwd = asString(thread.cwd);
          const stale = id !== void 0 && this.suppressedThreads.has(id) || id !== this.state.activeThreadId && this.state.busy || id !== this.state.activeThreadId && threadCwd !== void 0 && threadCwd !== this.state.settings.workspace;
          if (!stale) {
            if (id !== void 0 && id === this.state.activeThreadId) {
              const view = normalizeThreadView(thread);
              if (view !== null) this.state.thread = { ...this.state.thread ?? view, ...view };
              this.persist();
              this.scheduleThreadsRefresh();
            } else {
              this.applyThread(thread);
              this.state.thread = normalizeThreadView(thread);
              this.persist();
              this.scheduleThreadsRefresh();
            }
          }
        }
        this.touch(true);
        return;
      }
      case "turn/started": {
        const turn = asRecord(params.turn);
        if (turn !== void 0) {
          const normalized = normalizeTurn(turn);
          this.activeTurnId = normalized.id;
          this.upsertTurn(normalized);
          this.state.busy = true;
          this.state.plan = null;
        }
        this.touch(true);
        return;
      }
      case "turn/completed": {
        const turn = asRecord(params.turn);
        if (turn !== void 0) {
          const normalized = normalizeTurn(turn);
          this.upsertTurn(normalized);
          const completedId = normalized.id;
          for (const [key, approval] of this.approvals) {
            if (approval.turnId === completedId) this.approvals.delete(key);
          }
        }
        this.state.busy = false;
        this.activeTurnId = void 0;
        this.scheduleRefreshAfterTurn();
        this.touch(true);
        return;
      }
      case "item/started":
      case "item/completed": {
        const item = asRecord(params.item);
        const turnId = asString(params.turnId);
        if (item !== void 0 && turnId !== void 0) {
          this.upsertItem(turnId, { ...item });
          this.touch(true);
        }
        return;
      }
      case "item/agentMessage/delta": {
        const turnId = asString(params.turnId);
        const itemId = asString(params.itemId);
        const delta = asString(params.delta);
        if (turnId !== void 0 && itemId !== void 0 && delta !== void 0) {
          const item = this.ensureItem(turnId, itemId, "agentMessage");
          item.text = `${asString(item.text) ?? ""}${delta}`;
          this.touch();
        }
        return;
      }
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta": {
        const turnId = asString(params.turnId);
        const itemId = asString(params.itemId);
        const delta = asString(params.delta);
        if (turnId !== void 0 && itemId !== void 0 && delta !== void 0) {
          const item = this.ensureItem(turnId, itemId, "reasoning");
          const field = notification.method === "item/reasoning/summaryTextDelta" ? "summary" : "content";
          const index = asNumber(notification.method === "item/reasoning/summaryTextDelta" ? params.summaryIndex : params.contentIndex) ?? 0;
          const parts = Array.isArray(item[field]) ? [...item[field]] : [];
          const current = typeof parts[index] === "string" ? parts[index] : "";
          parts[index] = `${current}${delta}`;
          item[field] = parts;
          this.touch();
        }
        return;
      }
      case "item/commandExecution/outputDelta": {
        const turnId = asString(params.turnId);
        const itemId = asString(params.itemId);
        const delta = asString(params.delta);
        if (turnId !== void 0 && itemId !== void 0 && delta !== void 0) {
          const item = this.ensureItem(turnId, itemId, "commandExecution");
          item.aggregatedOutput = `${asString(item.aggregatedOutput) ?? ""}${delta}`;
          this.touch();
        }
        return;
      }
      case "item/fileChange/outputDelta":
      case "item/fileChange/patchUpdated": {
        return;
      }
      case "turn/plan/updated": {
        const plan = Array.isArray(params.plan) ? params.plan.map((entry) => {
          const record = asRecord(entry) ?? {};
          return { step: asString(record.step) ?? "", status: asString(record.status) ?? "pending" };
        }) : [];
        this.state.plan = { explanation: asString(params.explanation) ?? null, steps: plan };
        this.touch(true);
        return;
      }
      case "thread/tokenUsage/updated": {
        const usage = asRecord(params.tokenUsage);
        const total = asRecord(usage?.total);
        const last = asRecord(usage?.last);
        if (total !== void 0) {
          this.state.tokenUsage = {
            totalTokens: asNumber(total.totalTokens) ?? 0,
            lastTokens: asNumber(last?.totalTokens) ?? asNumber(total.totalTokens) ?? 0,
            inputTokens: asNumber(total.inputTokens) ?? 0,
            cachedInputTokens: asNumber(total.cachedInputTokens) ?? 0,
            outputTokens: asNumber(total.outputTokens) ?? 0,
            contextWindow: asNumber(usage?.modelContextWindow) ?? null
          };
          this.touch();
        }
        return;
      }
      case "account/rateLimits/updated": {
        const rateLimits = asRecord(params.rateLimits);
        if (rateLimits !== void 0) {
          this.state.rateLimits = rateLimits;
          this.state.rateLimitError = null;
          this.touch(true);
        }
        return;
      }
      case "account/updated": {
        if (this.state.account !== null) {
          const planType = asString(params.planType);
          if (planType !== void 0) this.state.account = { ...this.state.account, planType };
          this.touch();
        }
        return;
      }
      case "thread/name/updated": {
        const name2 = asString(params.threadName) ?? "";
        if (this.state.thread !== null && this.state.thread.id === asString(params.threadId)) {
          this.state.thread = { ...this.state.thread, name: name2 };
        }
        const threadId = asString(params.threadId);
        if (threadId !== void 0) {
          this.state.threads = this.state.threads.map((thread) => thread.id === threadId ? { ...thread, name: name2 } : thread);
        }
        this.touch(false);
        return;
      }
      case "thread/settings/updated": {
        const settings = asRecord(params.threadSettings);
        if (settings !== void 0 && this.state.thread !== null) {
          const model = asString(settings.model);
          const effort = asString(settings.effort);
          this.state.thread = {
            ...this.state.thread,
            ...model === void 0 ? {} : { model },
            ...effort === void 0 ? {} : { effort }
          };
        }
        this.touch(false);
        return;
      }
      case "serverRequest/resolved": {
        const requestId = params.requestId;
        if (typeof requestId === "number" || typeof requestId === "string") {
          const removed = this.approvals.delete(String(requestId));
          if (removed) this.touch(true);
        }
        return;
      }
      case "warning":
      case "configWarning":
      case "deprecationNotice": {
        const message = asString(params.message) ?? asString(params.summary);
        if (message !== void 0) this.pushWarning(message);
        return;
      }
      case "error": {
        const error = asRecord(params.error);
        const message = asString(error?.message) ?? "Codex \u62A5\u544A\u4E86\u4E00\u4E2A\u9519\u8BEF";
        this.pushWarning(message);
        return;
      }
      default:
        return;
    }
  }
  handleServerRequest(request) {
    const view = approvalView(request);
    if (view !== void 0) {
      this.approvals.set(view.id, { ...view, rawId: request.id });
      this.touch(true);
      return;
    }
    try {
      this.client.respondError(request.id, -32601, `dsh-agent-delegation: ${request.method} \u6682\u4E0D\u652F\u6301`);
    } catch {
    }
    this.pushWarning(`Codex \u8BF7\u6C42\u4E86\u6682\u4E0D\u652F\u6301\u7684\u4EA4\u4E92\uFF1A${request.method}`);
  }
  handleExit(reason) {
    this.state.ready = false;
    this.state.phase = "error";
    this.state.error = reason;
    this.state.busy = false;
    this.activeTurnId = void 0;
    this.restoreAttempted = false;
    this.approvals.clear();
    this.pushWarning(reason);
    this.touch(true);
  }
  scheduleThreadsRefresh() {
    void this.loadThreadsInternal().then(() => this.touch(false)).catch(() => void 0);
  }
  scheduleRefreshAfterTurn() {
    if (this.refreshAfterTurnTimer !== void 0) clearTimeout(this.refreshAfterTurnTimer);
    this.refreshAfterTurnTimer = setTimeout(() => {
      this.refreshAfterTurnTimer = void 0;
      void Promise.allSettled([this.loadThreadsInternal(), this.refreshAccountInternal()]).then(() => this.touch(false));
    }, 50);
    this.refreshAfterTurnTimer.unref?.();
  }
  // ── turn/item helpers ─────────────────────────────────────────────────────
  upsertTurn(turn) {
    const index = this.state.turns.findIndex((entry) => entry.id === turn.id);
    if (index < 0) {
      this.state.turns.push(turn);
      return;
    }
    const existing = this.state.turns[index];
    const items = [...existing.items];
    for (const item of turn.items) {
      const id = asString(item.id);
      const at = id === void 0 ? -1 : items.findIndex((entry) => entry.id === id);
      if (at >= 0) items[at] = item;
      else items.push(item);
    }
    this.state.turns[index] = { ...existing, ...turn, items };
  }
  ensureTurn(turnId) {
    let turn = this.state.turns.find((entry) => entry.id === turnId);
    if (turn === void 0) {
      turn = { id: turnId, status: "inProgress", error: null, items: [] };
      this.state.turns.push(turn);
    }
    return turn;
  }
  upsertItem(turnId, item) {
    const turn = this.ensureTurn(turnId);
    const id = asString(item.id);
    if (id === void 0) {
      turn.items.push(item);
      return;
    }
    const index = turn.items.findIndex((entry) => entry.id === id);
    if (index >= 0) turn.items[index] = item;
    else turn.items.push(item);
  }
  ensureItem(turnId, itemId, type) {
    const turn = this.ensureTurn(turnId);
    let index = turn.items.findIndex((entry) => entry.id === itemId);
    if (index < 0) {
      const placeholder = { id: itemId, type };
      if (type === "agentMessage") placeholder.text = "";
      if (type === "reasoning") {
        placeholder.summary = [];
        placeholder.content = [];
      }
      if (type === "commandExecution") placeholder.aggregatedOutput = "";
      turn.items.push(placeholder);
      index = turn.items.length - 1;
    }
    return turn.items[index];
  }
  pushWarning(message) {
    const trimmed = message.trim();
    if (trimmed.length === 0) return;
    if (this.state.warnings[this.state.warnings.length - 1] === trimmed) return;
    this.state.warnings = [...this.state.warnings.slice(-(MAX_WARNINGS - 1)), trimmed];
    this.touch(false);
  }
  // ── broadcast ─────────────────────────────────────────────────────────────
  touch(immediate = false) {
    this.revision += 1;
    if (this.listeners.size === 0) return;
    if (immediate) {
      this.flushBroadcast();
      return;
    }
    if (this.broadcastTimer !== void 0) return;
    const elapsed = Date.now() - this.lastBroadcastAt;
    const delay = Math.max(0, this.broadcastMs - elapsed);
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = void 0;
      this.flushBroadcast();
    }, delay);
    this.broadcastTimer.unref?.();
  }
  flushBroadcast() {
    if (this.broadcastTimer !== void 0) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = void 0;
    }
    this.lastBroadcastAt = Date.now();
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
      }
    }
  }
};

// src/muse-chat.ts
import { existsSync as existsSync4, mkdirSync as mkdirSync2, readFileSync as readFileSync4, renameSync as renameSync2, statSync as statSync2, writeFileSync as writeFileSync2 } from "fs";
import { homedir as homedir3 } from "os";
import { dirname as dirname4, join as join4, resolve as resolve2 } from "path";
var MUSE_APPROVAL_MODES2 = ["onRequest", "promptUnmatched", "allowAll", "denyUnmatched"];
var DEFAULT_APPROVAL2 = "onRequest";
var MAX_WARNINGS2 = 30;
function describe2(error) {
  return error instanceof Error ? error.message : String(error);
}
function asRecord2(value) {
  return typeof value === "object" && value !== null ? value : void 0;
}
function asString2(value) {
  return typeof value === "string" ? value : void 0;
}
function asNumber2(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : void 0;
}
function isDirectory2(path) {
  try {
    return statSync2(path).isDirectory();
  } catch {
    return false;
  }
}
function normalizeWorkspace2(value) {
  if (typeof value !== "string") return void 0;
  const trimmed = value.trim();
  if (trimmed.length === 0) return void 0;
  try {
    return resolve2(trimmed);
  } catch {
    return void 0;
  }
}
function capText2(text, max) {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}
\u2026\uFF08\u5DF2\u622A\u65AD\uFF09`;
}
function mapStatus(status) {
  if (status === "inProgress") return "inProgress";
  if (status === "completed") return "completed";
  if (status === "failed" || status === "timedOut") return "failed";
  if (status === "cancelled") return "cancelled";
  if (status === "rejected") return "declined";
  return typeof status === "string" ? status : "completed";
}
function defaultStateFile2() {
  return join4(homedir3(), ".dsh", "agent-delegation-muse.json");
}
function trimItem2(item) {
  const copy = { ...item };
  if (typeof copy.text === "string" && copy.text.length > 8e4) copy.text = capText2(copy.text, 8e4);
  if (typeof copy.aggregatedOutput === "string" && copy.aggregatedOutput.length > 32e3) copy.aggregatedOutput = capText2(copy.aggregatedOutput, 32e3);
  if (typeof copy.command === "string" && copy.command.length > 8e3) copy.command = capText2(copy.command, 8e3);
  return copy;
}
function effortsFromModel(raw) {
  const described = Array.isArray(raw.reasoningEffortVariants) ? raw.reasoningEffortVariants : void 0;
  if (described !== void 0 && described.length > 0) {
    const mapped = described.map((entry) => {
      if (typeof entry === "string") return { value: entry, label: entry, description: "" };
      const record = asRecord2(entry) ?? {};
      const value = asString2(record.tier) ?? asString2(record.reasoningEffort) ?? "";
      return { value, label: value, description: asString2(record.description) ?? "" };
    }).filter((entry) => entry.value.length > 0);
    if (mapped.length > 0) return mapped;
  }
  const variants = raw.variants ?? raw.reasoningEffortVariants;
  if (Array.isArray(variants)) {
    return variants.map((entry) => typeof entry === "string" ? { value: entry, label: entry, description: "" } : (() => {
      const record = asRecord2(entry) ?? {};
      const value = asString2(record.tier) ?? asString2(record.value) ?? "";
      return { value, label: value, description: asString2(record.description) ?? "" };
    })()).filter((entry) => entry.value.length > 0);
  }
  return [];
}
var MuseChatService = class {
  options;
  stateFile;
  broadcastMs;
  listeners = /* @__PURE__ */ new Set();
  pendingApprovals = /* @__PURE__ */ new Map();
  rawItems = /* @__PURE__ */ new Map();
  suppressedSessions = /* @__PURE__ */ new Set();
  rawModels = /* @__PURE__ */ new Map();
  state;
  revision = 0;
  client;
  session;
  activeTurn;
  activeTurnId;
  ensurePromise;
  refreshTimer;
  broadcastTimer;
  lastBroadcastAt = 0;
  disposed = false;
  restoreAttempted = false;
  itemCounter = 0;
  now;
  constructor(options = {}) {
    this.options = options;
    this.now = () => Date.now();
    this.stateFile = options.stateFile ?? defaultStateFile2();
    this.broadcastMs = options.broadcastMs ?? 80;
    this.state = this.initialState();
    this.loadPersisted();
  }
  // ── public API ────────────────────────────────────────────────────────────
  getSnapshot() {
    return {
      revision: this.revision,
      phase: this.state.phase,
      ready: this.state.ready,
      busy: this.state.busy,
      error: this.state.error,
      settings: { ...this.state.settings },
      models: this.state.models,
      account: this.state.account,
      rateLimits: this.state.rateLimits,
      rateLimitError: this.state.rateLimitError,
      threads: this.state.threads,
      activeThreadId: this.state.activeThreadId,
      thread: this.state.thread,
      turns: this.state.turns.map((turn) => ({ ...turn, items: turn.items.map(trimItem2) })),
      approvals: [...this.pendingApprovals.values()].map((entry) => entry.view),
      plan: null,
      tokenUsage: this.state.tokenUsage,
      warnings: this.state.warnings,
      updatedAt: this.now()
    };
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  async ensureReady() {
    if (this.disposed) throw new Error("Muse \u670D\u52A1\u5DF2\u5173\u95ED");
    if (this.state.ready && this.client !== void 0) return;
    if (this.ensurePromise !== void 0) return this.ensurePromise;
    this.ensurePromise = this.ensureReadyInternal().finally(() => {
      this.ensurePromise = void 0;
    });
    return this.ensurePromise;
  }
  async ensureReadyInternal() {
    this.state.phase = "starting";
    this.state.error = null;
    this.touch(true);
    try {
      if (this.client !== void 0) {
        const old = this.client;
        this.client = void 0;
        try {
          await old.close();
        } catch {
        }
      }
      this.client = await this.createClient();
      const connectedClient = this.client;
      connectedClient.closed?.then(() => {
        if (this.client === connectedClient) this.handleClientClosed();
      }).catch(() => void 0);
      await Promise.allSettled([
        this.refreshUsageInternal(),
        this.loadModelsInternal(),
        this.loadThreadsInternal()
      ]);
      this.reconcileSettings();
      if (!this.restoreAttempted) {
        this.restoreAttempted = true;
        if (this.state.activeThreadId !== null) {
          try {
            await this.resumeSessionInternal(this.state.activeThreadId);
          } catch (error) {
            this.pushWarning(`\u65E0\u6CD5\u6062\u590D\u4E0A\u6B21\u7684 Muse \u4F1A\u8BDD\uFF1A${describe2(error)}`);
            this.clearActiveThread();
            this.persist();
          }
        }
      }
      this.state.phase = "ready";
      this.state.ready = true;
      this.state.error = null;
      this.touch(true);
    } catch (error) {
      this.state.phase = "error";
      this.state.ready = false;
      this.state.error = describe2(error);
      this.touch(true);
      throw error;
    }
  }
  async createClient() {
    if (this.options.createClient !== void 0) {
      return this.options.createClient({ ...this.options.museCommand === void 0 ? {} : { museBin: this.options.museCommand }, workspace: this.state.settings.workspace });
    }
    let sdk;
    try {
      sdk = await import("@muse-code/sdk");
    } catch (error) {
      throw new Error(`\u65E0\u6CD5\u52A0\u8F7D @muse-code/sdk\uFF1A${describe2(error)}`);
    }
    const museBin = resolveMuseBinary(this.options.museCommand);
    const client = await sdk.MuseClient.spawn({
      ...museBin === void 0 ? {} : { museBin },
      args: ["serve", "--trust-workspace"],
      cwd: this.state.settings.workspace,
      env: { ...process.env },
      clientInfo: { name: "dsh_agent_delegation", version: "0.3.5" },
      capabilities: { experimentalApi: true },
      onStderr: (chunk) => {
        this.options.logger?.warn?.("agent-delegation: muse stderr: " + chunk.slice(0, 300));
      }
    });
    return client;
  }
  async refresh() {
    await this.ensureReady();
    await Promise.allSettled([
      this.refreshUsageInternal(),
      this.loadModelsInternal(),
      this.loadThreadsInternal()
    ]);
    this.reconcileSettings();
    this.touch(true);
    return this.getSnapshot();
  }
  async saveSettings(patch) {
    if (patch.workspace !== void 0) {
      const workspace = normalizeWorkspace2(patch.workspace);
      if (workspace === void 0 || !isDirectory2(workspace)) throw new Error("\u5DE5\u4F5C\u76EE\u5F55\u4E0D\u5B58\u5728\u6216\u4E0D\u662F\u6587\u4EF6\u5939");
      if (workspace !== this.state.settings.workspace) {
        if (this.state.busy) throw new Error("Muse \u6B63\u5728\u56DE\u590D\uFF0C\u8BF7\u7B49\u5F85\u7ED3\u675F\u6216\u5148\u505C\u6B62\u540E\u518D\u5207\u6362\u5DE5\u4F5C\u533A");
        this.state.settings.workspace = workspace;
        this.clearActiveThread();
        if (this.state.ready) await this.loadThreadsInternal().catch(() => void 0);
      }
    }
    if (patch.model !== void 0) {
      if (this.state.models.length > 0 && !this.state.models.some((model) => model.id === patch.model)) {
        throw new Error(`\u672A\u77E5\u7684 Muse \u6A21\u578B\uFF1A${patch.model}`);
      }
      if (this.state.settings.model !== patch.model) {
        this.state.settings.model = patch.model;
        this.ensureEffortValid();
      }
    }
    if (patch.effort !== void 0) {
      const allowed = this.currentModel()?.efforts.map((entry) => entry.value) ?? [];
      if (allowed.length > 0 && !allowed.includes(patch.effort)) {
        throw new Error(`\u6A21\u578B ${this.state.settings.model} \u4E0D\u652F\u6301\u63A8\u7406\u5F3A\u5EA6 ${patch.effort}`);
      }
      this.state.settings.effort = patch.effort;
    }
    if (patch.approvalPolicy !== void 0) {
      if (!MUSE_APPROVAL_MODES2.includes(patch.approvalPolicy)) throw new Error("\u65E0\u6548\u7684 Muse \u5BA1\u6279\u6A21\u5F0F");
      this.state.settings.approvalPolicy = patch.approvalPolicy;
      if (this.session !== void 0 && this.state.ready) {
        try {
          await this.session.setApprovalMode?.(patch.approvalPolicy);
        } catch (error) {
          this.pushWarning(`\u66F4\u65B0 Muse \u5BA1\u6279\u6A21\u5F0F\u5931\u8D25\uFF1A${describe2(error)}`);
        }
      }
    }
    this.persist();
    this.touch(true);
    return this.getSnapshot();
  }
  async newThread() {
    if (this.state.busy) throw new Error("Muse \u6B63\u5728\u56DE\u590D\uFF0C\u8BF7\u7B49\u5F85\u7ED3\u675F\u6216\u5148\u505C\u6B62");
    await this.ensureReady().catch(() => void 0);
    this.clearActiveThread();
    this.persist();
    this.touch(true);
    return this.getSnapshot();
  }
  async selectThread(threadId) {
    if (this.state.busy) throw new Error("Muse \u6B63\u5728\u56DE\u590D\uFF0C\u8BF7\u7B49\u5F85\u7ED3\u675F\u6216\u5148\u505C\u6B62");
    await this.ensureReady();
    const id = threadId.trim();
    if (id.length === 0) throw new Error("\u7F3A\u5C11 sessionId");
    await this.resumeSessionInternal(id);
    this.persist();
    this.touch(true);
    return this.getSnapshot();
  }
  async send(text) {
    const prompt = text.trim();
    if (prompt.length === 0) throw new Error("\u8BF7\u8F93\u5165\u8981\u53D1\u9001\u7ED9 Muse \u7684\u5185\u5BB9");
    await this.ensureReady();
    if (this.state.busy) throw new Error("Muse \u6B63\u5728\u56DE\u590D\uFF0C\u8BF7\u7B49\u5F85\u7ED3\u675F\u6216\u70B9\u51FB\u505C\u6B62");
    const settings = this.state.settings;
    try {
      if (this.session === void 0) {
        const created = await this.client.startSession({
          workspaceRoot: settings.workspace,
          approvalMode: settings.approvalPolicy,
          ...settings.model.length > 0 ? { modelId: settings.model } : {}
        });
        this.attachSession(created);
        this.state.activeThreadId = created.sessionId;
        this.state.thread = this.threadViewFromSession(created);
        this.state.turns = [];
        this.state.tokenUsage = null;
        this.rememberSession(created);
        this.persist();
        if (this.state.models.length === 0) {
          await this.loadModelsInternal(created.sessionId).catch((error) => {
            this.pushWarning(`\u8BFB\u53D6 Muse \u6A21\u578B\u5217\u8868\u5931\u8D25\uFF1A${describe2(error)}`);
          });
        }
      }
      if (this.session === void 0) throw new Error("Muse \u4F1A\u8BDD\u521B\u5EFA\u5931\u8D25");
      await this.applySettingsToSession(this.session, settings);
    } catch (error) {
      this.state.busy = false;
      this.state.error = this.withLoginHint(describe2(error));
      this.touch(true);
      throw error;
    }
    this.state.error = null;
    this.state.busy = true;
    this.touch(true);
    try {
      const turn = await this.session.sendUserTurn({ input: [{ type: "text", text: prompt }] });
      this.activeTurn = turn;
      this.activeTurnId = turn.turnId;
      this.upsertTurn({ id: turn.turnId, status: "inProgress", error: null, items: [] });
      this.touch(true);
      void this.followTurn(turn, this.session);
      return { threadId: this.session.sessionId, turnId: turn.turnId };
    } catch (error) {
      this.state.busy = false;
      this.state.error = this.withLoginHint(describe2(error));
      this.touch(true);
      throw error;
    }
  }
  async interrupt() {
    if (!this.state.busy || this.activeTurn === void 0) throw new Error("\u5F53\u524D\u6CA1\u6709\u6B63\u5728\u8FD0\u884C\u7684 Muse \u56DE\u5408");
    this.settlePendingApprovals();
    try {
      await this.activeTurn.interrupt?.();
    } catch (error) {
      this.pushWarning(`\u505C\u6B62 Muse \u56DE\u5408\u5931\u8D25\uFF1A${describe2(error)}`);
      throw error;
    }
    this.touch(true);
    return this.getSnapshot();
  }
  async answerApproval(id, choiceId) {
    const pending = this.pendingApprovals.get(String(id));
    if (pending === void 0) throw new Error("\u8BE5\u5BA1\u6279\u5DF2\u5904\u7406\u6216\u5DF2\u8FC7\u671F");
    const original = pending.choiceIds.get(choiceId);
    if (original === void 0) throw new Error("\u65E0\u6548\u7684\u5BA1\u6279\u9009\u9879");
    this.pendingApprovals.delete(String(id));
    pending.resolve({ choiceId: original });
    this.touch(true);
    return this.getSnapshot();
  }
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.refreshTimer !== void 0) clearTimeout(this.refreshTimer);
    if (this.broadcastTimer !== void 0) clearTimeout(this.broadcastTimer);
    this.listeners.clear();
    this.settlePendingApprovals();
    const client = this.client;
    this.client = void 0;
    this.session = void 0;
    this.activeTurn = void 0;
    if (client !== void 0) {
      try {
        await client.close();
      } catch {
      }
    }
  }
  // ── state / persistence ───────────────────────────────────────────────────
  initialState() {
    return {
      phase: "idle",
      ready: false,
      busy: false,
      error: null,
      settings: {
        workspace: this.defaultWorkspace(),
        model: (this.options.defaultModel ?? "").trim(),
        effort: "",
        approvalPolicy: this.options.defaultApprovalPolicy ?? DEFAULT_APPROVAL2,
        sandbox: "trusted"
      },
      models: [],
      account: null,
      rateLimits: null,
      rateLimitError: null,
      threads: [],
      activeThreadId: null,
      thread: null,
      turns: [],
      tokenUsage: null,
      warnings: []
    };
  }
  defaultWorkspace() {
    const configured = normalizeWorkspace2(this.options.defaultWorkspace);
    if (configured !== void 0 && isDirectory2(configured)) return configured;
    let resolved;
    try {
      resolved = normalizeWorkspace2(this.options.resolveWorkspace?.());
    } catch {
    }
    if (resolved !== void 0 && isDirectory2(resolved)) return resolved;
    const cwd = normalizeWorkspace2(process.cwd());
    if (cwd !== void 0 && isDirectory2(cwd)) return cwd;
    return homedir3();
  }
  loadPersisted() {
    let persisted;
    try {
      if (existsSync4(this.stateFile)) {
        const parsed = JSON.parse(readFileSync4(this.stateFile, "utf8"));
        if (parsed !== null && typeof parsed === "object") persisted = parsed;
      }
    } catch (error) {
      this.pushWarning(`\u8BFB\u53D6 Muse \u8BBE\u7F6E\u5931\u8D25\uFF1A${describe2(error)}`);
    }
    if (persisted === void 0) return;
    const saved = asRecord2(persisted.settings) ?? {};
    const savedWorkspace = normalizeWorkspace2(saved.workspace);
    if (savedWorkspace !== void 0 && isDirectory2(savedWorkspace)) this.state.settings.workspace = savedWorkspace;
    if (typeof saved.model === "string") this.state.settings.model = saved.model;
    if (typeof saved.effort === "string") this.state.settings.effort = saved.effort;
    if (typeof saved.approvalPolicy === "string" && MUSE_APPROVAL_MODES2.includes(saved.approvalPolicy)) {
      this.state.settings.approvalPolicy = saved.approvalPolicy;
    }
    if (typeof persisted.sessionId === "string" && persisted.sessionId.length > 0 && persisted.sessionWorkspace === this.state.settings.workspace) {
      this.state.activeThreadId = persisted.sessionId;
    }
  }
  persist() {
    try {
      mkdirSync2(dirname4(this.stateFile), { recursive: true });
      const sessionId = this.state.activeThreadId;
      const data = {
        version: 1,
        settings: { ...this.state.settings },
        sessionId,
        sessionWorkspace: sessionId !== null ? this.state.settings.workspace : null
      };
      const temp = `${this.stateFile}.tmp`;
      writeFileSync2(temp, `${JSON.stringify(data, null, 2)}
`, "utf8");
      renameSync2(temp, this.stateFile);
    } catch (error) {
      this.pushWarning(`\u4FDD\u5B58 Muse \u8BBE\u7F6E\u5931\u8D25\uFF1A${describe2(error)}`);
    }
  }
  // ── loading ───────────────────────────────────────────────────────────────
  async refreshUsageInternal() {
    try {
      const result = asRecord2(await this.client.readUsage());
      const usage = asRecord2(result?.usage);
      if (usage === void 0) {
        this.state.rateLimits = null;
        this.state.rateLimitError = "Muse \u6CA1\u6709\u8FD4\u56DE\u8BA2\u9605\u989D\u5EA6\uFF08\u8BF7\u786E\u8BA4\u5DF2\u767B\u5F55 Muse Code\uFF09";
        return;
      }
      const window = asRecord2(usage.window) ?? {};
      const weekly = asRecord2(usage.weekly) ?? {};
      const tier = asString2(usage.tier) ?? null;
      this.state.account = { type: "muse", email: null, planType: tier };
      this.state.rateLimits = {
        limitId: "muse",
        planType: tier,
        primary: {
          usedPercent: asNumber2(window.usedPercent) ?? 0,
          windowDurationMins: asNumber2(window.windowDurationMins) ?? 300,
          resetsAt: Math.floor((asNumber2(window.resetsAtMs) ?? 0) / 1e3)
        },
        secondary: {
          usedPercent: asNumber2(weekly.usedPercent) ?? 0,
          windowDurationMins: 10080,
          resetsAt: Math.floor((asNumber2(weekly.resetsAtMs) ?? 0) / 1e3)
        }
      };
      this.state.rateLimitError = null;
    } catch (error) {
      this.state.rateLimits = null;
      this.state.rateLimitError = describe2(error);
    }
  }
  async loadModelsInternal(sessionId) {
    const result = asRecord2(await this.client.listModels(sessionId === void 0 ? {} : { sessionId }));
    const data = Array.isArray(result?.models) ? result.models : [];
    const models = [];
    this.rawModels.clear();
    for (const rawValue of data) {
      const raw = asRecord2(rawValue);
      if (raw === void 0) continue;
      const id = asString2(raw.modelId);
      if (id === void 0) continue;
      this.rawModels.set(id, raw);
      const efforts = effortsFromModel(raw);
      const defaultEffort = asString2(raw.defaultReasoningEffort) ?? efforts[0]?.value ?? "";
      models.push({
        id,
        displayName: asString2(raw.displayLabel) ?? id,
        description: asString2(raw.description) ?? "",
        isDefault: raw.isDefault === true,
        defaultEffort,
        efforts: efforts.length > 0 ? efforts : defaultEffort.length > 0 ? [{ value: defaultEffort, label: defaultEffort, description: "" }] : []
      });
    }
    if (models.length > 0) this.state.models = models;
    this.reconcileSettings();
  }
  currentModel() {
    return this.state.models.find((model) => model.id === this.state.settings.model) ?? this.state.models.find((model) => model.isDefault) ?? this.state.models[0];
  }
  ensureEffortValid() {
    const model = this.currentModel();
    if (model === void 0) return;
    const values = model.efforts.map((entry) => entry.value);
    if (this.state.settings.effort.length === 0 || values.length > 0 && !values.includes(this.state.settings.effort)) {
      this.state.settings.effort = values.includes(model.defaultEffort) ? model.defaultEffort : values[0] ?? "";
    }
  }
  reconcileSettings() {
    if (this.state.models.length === 0) return;
    if (!this.state.models.some((model) => model.id === this.state.settings.model)) {
      const fallback = this.state.models.find((model) => model.isDefault) ?? this.state.models[0];
      this.state.settings.model = fallback.id;
    }
    this.ensureEffortValid();
  }
  async loadThreadsInternal() {
    const result = asRecord2(await this.client.listSessions({
      workspaceRoot: this.state.settings.workspace,
      limit: 30,
      sort: "updated"
    }));
    const sessions = Array.isArray(result?.sessions) ? result.sessions : [];
    const threads = [];
    for (const rawValue of sessions) {
      const raw = asRecord2(rawValue);
      if (raw === void 0) continue;
      const id = asString2(raw.sessionId);
      if (id === void 0) continue;
      threads.push({
        id,
        name: asString2(raw.name) ?? asString2(raw.title) ?? asString2(raw.generatedName) ?? "",
        preview: asString2(raw.firstUserPrompt) ?? asString2(raw.title) ?? "",
        model: asString2(raw.modelId) ?? null,
        updatedAt: Date.parse(asString2(raw.updatedAt) ?? "") || this.now(),
        status: raw.activeTurnId != null ? "active" : "idle"
      });
    }
    if (this.state.activeThreadId !== null && !threads.some((thread) => thread.id === this.state.activeThreadId) && this.state.thread !== null) {
      threads.unshift({
        id: this.state.activeThreadId,
        name: this.state.thread.name,
        preview: this.state.thread.preview,
        model: this.state.thread.model,
        updatedAt: this.now(),
        status: "active"
      });
    }
    this.state.threads = threads;
  }
  // ── session / turn handling ───────────────────────────────────────────────
  attachSession(session) {
    this.session = session;
    session.onApproval?.(async (request) => await this.handleApprovalRequest(request));
    session.onApprovalError?.((failure) => {
      this.pushWarning(`Muse \u5BA1\u6279\u63D0\u4EA4\u5931\u8D25\uFF1A${describe2(failure)}`);
    });
  }
  async applySettingsToSession(session, settings) {
    if (settings.model.length > 0 && typeof session.setModel === "function") {
      const raw = this.rawModels.get(settings.model);
      await session.setModel({
        modelId: settings.model,
        ...raw?.providerId !== void 0 ? { providerId: raw.providerId } : {},
        ...raw?.profileId !== void 0 ? { profileId: raw.profileId } : {},
        ...raw?.displayLabel !== void 0 ? { displayLabel: raw.displayLabel } : {}
      });
    }
    if (settings.effort.length > 0 && typeof session.setReasoningEffort === "function") {
      await session.setReasoningEffort(settings.effort);
    }
    if (typeof session.setApprovalMode === "function") {
      await session.setApprovalMode(settings.approvalPolicy);
    }
  }
  threadViewFromSession(session) {
    return {
      id: session.sessionId,
      name: session.name ?? session.title ?? "",
      preview: session.firstUserPrompt ?? session.title ?? "",
      model: session.modelId ?? null,
      effort: this.state.settings.effort || null,
      cwd: session.workspaceRoot ?? this.state.settings.workspace
    };
  }
  rememberSession(session) {
    const thread = {
      id: session.sessionId,
      name: session.name ?? session.title ?? "",
      preview: session.firstUserPrompt ?? session.title ?? "",
      model: session.modelId ?? null,
      updatedAt: this.now(),
      status: "active"
    };
    this.suppressedSessions.delete(session.sessionId);
    this.state.threads = [thread, ...this.state.threads.filter((entry) => entry.id !== session.sessionId)];
  }
  async resumeSessionInternal(sessionId) {
    const result = asRecord2(await this.client.resumeSession({ sessionId })) ?? {};
    const session = asRecord2(result.session);
    if (session === void 0) throw new Error("Muse session/resume \u672A\u8FD4\u56DE\u4F1A\u8BDD");
    this.attachSession(session);
    this.state.activeThreadId = session.sessionId;
    this.suppressedSessions.delete(session.sessionId);
    this.session = session;
    this.state.thread = this.threadViewFromSession(session);
    if (this.state.models.length === 0) {
      await this.loadModelsInternal(session.sessionId).catch((error) => {
        this.pushWarning(`\u8BFB\u53D6 Muse \u6A21\u578B\u5217\u8868\u5931\u8D25\uFF1A${describe2(error)}`);
      });
    }
    this.state.turns = this.turnsFromResume(result, session);
    this.state.tokenUsage = null;
    this.state.busy = false;
    this.activeTurnId = void 0;
    this.activeTurn = void 0;
    this.state.error = null;
    this.rememberSession(session);
  }
  turnsFromResume(result, session) {
    let items;
    const history = asRecord2(result.history);
    if (Array.isArray(history?.items)) items = history.items;
    if (items === void 0) {
      const fold = asRecord2(session.fold);
      const store = fold?.items;
      if (store !== void 0 && typeof store.list === "function") items = store.list();
      else if (Array.isArray(store)) items = store;
    }
    if (items === void 0) return [];
    this.rawItems.clear();
    const turns = /* @__PURE__ */ new Map();
    const lastTurn = asRecord2(result.lastTurn);
    for (const rawValue of items) {
      const raw = asRecord2(rawValue);
      if (raw === void 0) continue;
      const itemId = asString2(raw.itemId) ?? `history-${this.itemCounter++}`;
      const turnId = asString2(raw.turnId) ?? asString2(lastTurn?.turnId) ?? "history";
      this.rawItems.set(itemId, raw);
      let turn = turns.get(turnId);
      if (turn === void 0) {
        turn = { id: turnId, status: "completed", error: null, items: [] };
        turns.set(turnId, turn);
      }
      const view = this.museItemToView(raw, itemId, turnId);
      turn.items.push(view);
      if (view.status === "inProgress" && session.sessionId === this.state.activeThreadId) {
        turn.status = "inProgress";
      }
    }
    if (lastTurn !== void 0) {
      const turnId = asString2(lastTurn.turnId);
      const turn = turnId === void 0 ? void 0 : turns.get(turnId);
      if (turn !== void 0) {
        if (lastTurn.terminal === "failed") {
          turn.status = "failed";
          turn.error = asString2(asRecord2(lastTurn.error)?.message) ?? "Muse \u56DE\u5408\u5931\u8D25";
        } else if (lastTurn.terminal === "cancelled") {
          turn.status = "interrupted";
        }
      }
    }
    return [...turns.values()];
  }
  async followTurn(turn, _session) {
    const turnId = turn.turnId;
    let itemsTask = Promise.resolve();
    let deltasTask = Promise.resolve();
    try {
      if (typeof turn.items === "function") {
        itemsTask = (async () => {
          try {
            for await (const raw of turn.items()) {
              const record = asRecord2(raw);
              if (record !== void 0) this.applyMuseItem(turnId, record);
            }
          } catch (error) {
            this.pushWarning(`\u8BFB\u53D6 Muse \u8F93\u51FA\u5931\u8D25\uFF1A${describe2(error)}`);
          }
        })();
      }
      if (typeof turn.deltas === "function") {
        deltasTask = (async () => {
          try {
            for await (const raw of turn.deltas()) {
              const record = asRecord2(raw);
              if (record !== void 0) this.applyMuseDelta(turnId, record);
            }
          } catch (error) {
            this.pushWarning(`\u8BFB\u53D6 Muse \u6D41\u5F0F\u8F93\u51FA\u5931\u8D25\uFF1A${describe2(error)}`);
          }
        })();
      }
      const outcome = await turn.completed;
      await Promise.race([
        Promise.allSettled([itemsTask, deltasTask]),
        new Promise((resolve3) => {
          const timer = setTimeout(resolve3, 1500);
          timer.unref?.();
        })
      ]);
      this.finishTurn(turnId, outcome);
    } catch (error) {
      await Promise.allSettled([itemsTask, deltasTask]);
      this.finishTurnWithError(turnId, describe2(error));
    }
  }
  finishTurn(turnId, outcomeValue) {
    const outcome = asRecord2(outcomeValue) ?? {};
    let status = "completed";
    let error = null;
    let usage;
    if (outcome.kind === "completed") {
      const params = asRecord2(outcome.params) ?? {};
      usage = asRecord2(params.usage);
      if (params.terminal === "failed") {
        status = "failed";
        error = this.withLoginHint(asString2(asRecord2(params.error)?.message) ?? asString2(params.reason) ?? "Muse \u56DE\u5408\u5931\u8D25");
      } else if (params.terminal === "cancelled") {
        status = "interrupted";
      }
    } else if (outcome.kind === "unqueued") {
      status = "interrupted";
      error = "Muse \u56DE\u5408\u5728\u5F00\u59CB\u524D\u88AB\u53D6\u6D88";
    } else {
      status = "failed";
      error = "Muse \u56DE\u5408\u5F02\u5E38\u7ED3\u675F";
    }
    this.applyTurnTerminal(turnId, status, error, usage);
  }
  finishTurnWithError(turnId, message) {
    this.applyTurnTerminal(turnId, "failed", message, void 0);
  }
  applyTurnTerminal(turnId, status, error, usage) {
    const turn = this.state.turns.find((entry) => entry.id === turnId);
    if (turn !== void 0) {
      turn.status = status;
      turn.error = error;
    }
    if (usage !== void 0) {
      const inputTokens = asNumber2(usage.inputTokens) ?? 0;
      const outputTokens = asNumber2(usage.outputTokens) ?? 0;
      const contextWindow = asNumber2(this.currentModelRaw()?.contextLimit) ?? null;
      this.state.tokenUsage = {
        totalTokens: inputTokens + outputTokens,
        lastTokens: inputTokens + outputTokens,
        inputTokens,
        cachedInputTokens: asNumber2(usage.cachedTokens) ?? 0,
        outputTokens,
        contextWindow
      };
    }
    this.state.busy = false;
    this.activeTurnId = void 0;
    this.activeTurn = void 0;
    this.state.error = status === "failed" ? error : null;
    this.settlePendingApprovals();
    this.scheduleAfterTurn();
    this.touch(true);
  }
  currentModelRaw() {
    return this.rawModels.get(this.state.settings.model);
  }
  withLoginHint(message) {
    if (/not logged in|run \/login|authRequired|no credential/i.test(message) && !/muse login/.test(message)) {
      return `${message} \u8BF7\u5728\u672C\u673A\u7EC8\u7AEF\u8FD0\u884C \`muse login\` \u5B8C\u6210 Meta \u8D26\u53F7\u767B\u5F55\u540E\u518D\u8BD5\u3002`;
    }
    return message;
  }
  museItemToView(raw, itemId, turnId) {
    const kind = asString2(raw.kind) ?? "systemNotice";
    const status = mapStatus(raw.status);
    const base = { id: itemId, turnId, status };
    if (kind === "userMessage") {
      const text = asString2(raw.text) ?? asString2(raw.visibleOutput) ?? "";
      return { ...base, type: "userMessage", content: [{ type: "text", text }] };
    }
    if (kind === "agentMessage") {
      return {
        ...base,
        type: "agentMessage",
        text: asString2(raw.text) ?? "",
        phase: raw.messagePhase === "commentary" ? "commentary" : "final_answer"
      };
    }
    if (kind === "reasoning") {
      return {
        ...base,
        type: "reasoning",
        summary: Array.isArray(raw.summary) ? raw.summary : [],
        content: asString2(raw.text) !== void 0 ? [raw.text] : Array.isArray(raw.content) ? raw.content : []
      };
    }
    if (kind === "toolCall" || kind === "userShell") {
      return {
        ...base,
        type: "commandExecution",
        command: asString2(raw.commandText) ?? asString2(raw.displayText) ?? asString2(raw.tool) ?? kind,
        cwd: asString2(raw.cwd) ?? this.state.settings.workspace,
        aggregatedOutput: asString2(raw.visibleOutput) ?? asString2(raw.text) ?? "",
        exitCode: asNumber2(raw.exitCode) ?? null
      };
    }
    return {
      ...base,
      type: "museEvent",
      kind,
      text: asString2(raw.text) ?? asString2(raw.visibleOutput) ?? asString2(raw.finalSummary) ?? asString2(raw.message) ?? "",
      tool: asString2(raw.tool)
    };
  }
  applyMuseItem(turnId, raw) {
    const itemId = asString2(raw.itemId) ?? `item-${this.itemCounter++}`;
    this.rawItems.set(itemId, raw);
    const view = this.museItemToView(raw, itemId, turnId);
    const turn = this.ensureTurn(turnId);
    const index = turn.items.findIndex((entry) => entry.id === itemId);
    if (index >= 0) {
      const existing = turn.items[index];
      if (mapStatus(raw.status) === "inProgress") {
        if (view.type === "agentMessage" && typeof existing.text === "string" && existing.text.length > String(view.text ?? "").length) view.text = existing.text;
        if (view.type === "reasoning") {
          const existingSummary = Array.isArray(existing.summary) ? existing.summary : [];
          const newSummary = Array.isArray(view.summary) ? view.summary : [];
          view.summary = newSummary.map((entry, i) => {
            const previous = existingSummary[i];
            return typeof previous === "string" && typeof entry === "string" && previous.length > entry.length ? previous : entry;
          });
        }
        if (view.type === "commandExecution" && typeof existing.aggregatedOutput === "string" && existing.aggregatedOutput.length > String(view.aggregatedOutput ?? "").length) {
          view.aggregatedOutput = existing.aggregatedOutput;
        }
      }
      turn.items[index] = view;
    } else {
      turn.items.push(view);
    }
    this.touch(mapStatus(raw.status) !== "inProgress");
  }
  applyMuseDelta(turnId, delta) {
    const itemId = asString2(delta.itemId);
    if (itemId === void 0) return;
    const text = asString2(delta.delta);
    if (text === void 0) return;
    const field = asString2(delta.field);
    const turn = this.ensureTurn(turnId);
    let view = turn.items.find((entry) => entry.id === itemId);
    if (view === void 0) {
      const raw = this.rawItems.get(itemId);
      view = raw === void 0 ? { id: itemId, type: "agentMessage", text: "", phase: "final_answer", status: "inProgress" } : this.museItemToView(raw, itemId, turnId);
      turn.items.push(view);
    }
    if (view.status !== "inProgress") return;
    if (view.type === "agentMessage") {
      view.text = `${asString2(view.text) ?? ""}${text}`;
    } else if (view.type === "reasoning") {
      if (field !== void 0 && !/summary/i.test(field)) {
        const content = Array.isArray(view.content) ? [...view.content] : [];
        content[0] = `${asString2(content[0]) ?? ""}${text}`;
        view.content = content;
      } else {
        const summary = Array.isArray(view.summary) ? [...view.summary] : [];
        summary[0] = `${asString2(summary[0]) ?? ""}${text}`;
        view.summary = summary;
      }
    } else if (view.type === "commandExecution") {
      view.aggregatedOutput = `${asString2(view.aggregatedOutput) ?? ""}${text}`;
    } else {
      view.text = `${asString2(view.text) ?? ""}${text}`;
    }
    this.touch();
  }
  handleApprovalRequest(requestValue) {
    const request = asRecord2(requestValue) ?? {};
    const approvalId = asString2(request.approvalId) ?? `approval-${this.itemCounter++}`;
    const choicesRaw = Array.isArray(request.availableChoices) ? request.availableChoices : [];
    const choiceIds = /* @__PURE__ */ new Map();
    const choices = [];
    for (const entry of choicesRaw) {
      const record = asRecord2(entry);
      if (record === void 0) continue;
      const choiceId = asString2(record.choiceId);
      if (choiceId === void 0) continue;
      const id = String(choices.length);
      choiceIds.set(id, choiceId);
      choices.push({ id, label: asString2(record.label) ?? choiceId, decision: record.decision ?? choiceId });
    }
    const raw = this.rawItems.get(asString2(request.itemId) ?? "") ?? {};
    const command = asString2(raw.commandText) ?? asString2(raw.displayText) ?? asString2(request.rawArgs) ?? asString2(raw.args);
    const toolName = asString2(request.toolName) ?? asString2(raw.tool) ?? "tool";
    const view = {
      id: approvalId,
      method: "muse/approval",
      kind: request.protectedWrite === true ? "fileChange" : "command",
      threadId: asString2(request.sessionId) ?? this.state.activeThreadId ?? "",
      turnId: asString2(request.turnId) ?? "",
      itemId: asString2(request.itemId) ?? "",
      title: request.protectedWrite === true ? "Muse \u8BF7\u6C42\u4FEE\u6539\u53D7\u4FDD\u62A4\u6587\u4EF6" : `Muse \u8BF7\u6C42\u6267\u884C\u5DE5\u5177\uFF1A${toolName}`,
      ...command === void 0 ? {} : { command: capText2(command, 4e3) },
      ...this.state.settings.workspace.length > 0 ? { cwd: this.state.settings.workspace } : {},
      ...asString2(request.reviewerReason) === void 0 ? {} : { reason: asString2(request.reviewerReason) },
      choices,
      createdAt: this.now()
    };
    return new Promise((resolve3) => {
      this.pendingApprovals.set(approvalId, { view, choiceIds, resolve: resolve3 });
      this.touch(true);
    });
  }
  settlePendingApprovals() {
    for (const [id, pending] of this.pendingApprovals) {
      this.pendingApprovals.delete(id);
      const denied = pending.view.choices.find((choice) => /denied|abort|timedOut/i.test(String(choice.decision))) ?? pending.view.choices[pending.view.choices.length - 1];
      const original = denied === void 0 ? void 0 : pending.choiceIds.get(denied.id);
      if (original !== void 0) pending.resolve({ choiceId: original });
    }
  }
  handleClientClosed() {
    if (this.disposed) return;
    this.state.ready = false;
    this.state.phase = "error";
    this.state.error = "Muse \u670D\u52A1\u5DF2\u65AD\u5F00";
    this.state.busy = false;
    this.activeTurnId = void 0;
    this.activeTurn = void 0;
    this.session = void 0;
    this.client = void 0;
    this.settlePendingApprovals();
    this.pushWarning("Muse \u670D\u52A1\u5DF2\u65AD\u5F00\uFF0C\u70B9\u51FB\u5237\u65B0\u6216\u91CD\u8BD5\u91CD\u65B0\u8FDE\u63A5");
    this.touch(true);
  }
  scheduleAfterTurn() {
    if (this.refreshTimer !== void 0) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = void 0;
      void Promise.allSettled([this.refreshUsageInternal(), this.loadThreadsInternal()]).then(() => this.touch(false));
    }, 50);
    this.refreshTimer.unref?.();
  }
  clearActiveThread() {
    if (this.state.activeThreadId !== null) this.suppressedSessions.add(this.state.activeThreadId);
    this.state.activeThreadId = null;
    this.state.thread = null;
    this.state.turns = [];
    this.state.tokenUsage = null;
    this.state.busy = false;
    this.state.error = null;
    this.activeTurnId = void 0;
    this.activeTurn = void 0;
    this.session = void 0;
    this.settlePendingApprovals();
    this.rawItems.clear();
    if (this.state.ready) this.persist();
  }
  // ── turn/item helpers ─────────────────────────────────────────────────────
  upsertTurn(turn) {
    const index = this.state.turns.findIndex((entry) => entry.id === turn.id);
    if (index >= 0) this.state.turns[index] = { ...this.state.turns[index], ...turn };
    else this.state.turns.push(turn);
  }
  ensureTurn(turnId) {
    let turn = this.state.turns.find((entry) => entry.id === turnId);
    if (turn === void 0) {
      turn = { id: turnId, status: "inProgress", error: null, items: [] };
      this.state.turns.push(turn);
    }
    return turn;
  }
  pushWarning(message) {
    const trimmed = message.trim();
    if (trimmed.length === 0) return;
    if (this.state.warnings[this.state.warnings.length - 1] === trimmed) return;
    this.state.warnings = [...this.state.warnings.slice(-(MAX_WARNINGS2 - 1)), trimmed];
    this.touch(false);
  }
  touch(immediate = false) {
    this.revision += 1;
    if (this.listeners.size === 0) return;
    if (immediate) {
      this.flushBroadcast();
      return;
    }
    if (this.broadcastTimer !== void 0) return;
    const elapsed = Date.now() - this.lastBroadcastAt;
    const delay = Math.max(0, this.broadcastMs - elapsed);
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = void 0;
      this.flushBroadcast();
    }, delay);
    this.broadcastTimer.unref?.();
  }
  flushBroadcast() {
    if (this.broadcastTimer !== void 0) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = void 0;
    }
    this.lastBroadcastAt = Date.now();
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
      }
    }
  }
};

// src/codex-chat-routes.ts
var CODEX_CHAT_ROUTE_BASE = "/plugins/dsh-agent-delegation";
var MUSE_CHAT_ROUTE_BASE = "/plugins/dsh-agent-delegation/muse";
var CODEX_CHAT_ROUTES = {
  state: `${CODEX_CHAT_ROUTE_BASE}/state`,
  events: `${CODEX_CHAT_ROUTE_BASE}/events`,
  action: `${CODEX_CHAT_ROUTE_BASE}/action`
};
var MUSE_CHAT_ROUTES = {
  state: `${MUSE_CHAT_ROUTE_BASE}/state`,
  events: `${MUSE_CHAT_ROUTE_BASE}/events`,
  action: `${MUSE_CHAT_ROUTE_BASE}/action`
};
var MAX_BODY = 1e6;
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body)
  });
  res.end(body);
}
function describe3(error) {
  return error instanceof Error ? error.message : String(error);
}
function isLoopback(req) {
  const address = req.socket?.remoteAddress ?? "";
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}
function normalizeOrigin(value) {
  return value.replace(/\/+$/, "").toLowerCase();
}
function sameOrigin(origin, expected) {
  if (normalizeOrigin(origin) === normalizeOrigin(expected)) return true;
  try {
    const originUrl = new URL(origin);
    const expectedUrl = new URL(expected);
    return originUrl.protocol === expectedUrl.protocol && originUrl.hostname === expectedUrl.hostname && originUrl.port === expectedUrl.port;
  } catch {
    return false;
  }
}
var BodyTooLargeError = class extends Error {
};
function readJson(req) {
  return new Promise((resolve3, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buffer.length;
      if (size > MAX_BODY) {
        reject(new BodyTooLargeError("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(buffer);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve3({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          reject(new Error("request body must be a JSON object"));
          return;
        }
        resolve3(parsed);
      } catch {
        reject(new Error("invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}
function registerChatRoutes(ctx, service, options) {
  const pluginCtx = ctx;
  if (typeof pluginCtx.inject !== "function") return;
  const routes = {
    state: `${options.basePath}/state`,
    events: `${options.basePath}/events`,
    action: `${options.basePath}/action`
  };
  pluginCtx.inject(["webServer"], (webCtx) => {
    const webServer = webCtx.webServer;
    if (webServer === void 0 || typeof webServer.register !== "function") return;
    const clients = /* @__PURE__ */ new Set();
    const guard = (req, res, method) => {
      if (!isLoopback(req)) {
        sendJson(res, 403, { ok: false, error: "loopback only" });
        return false;
      }
      if (req.method !== method) {
        sendJson(res, 405, { ok: false, error: "method not allowed" });
        return false;
      }
      const site = String(req.headers["sec-fetch-site"] ?? "");
      if (site === "cross-site") {
        sendJson(res, 403, { ok: false, error: "cross-site request refused" });
        return false;
      }
      const origin = req.headers.origin;
      if (typeof origin === "string" && origin.length > 0) {
        let expected;
        try {
          const value = webServer.getOrigin?.();
          expected = typeof value === "string" ? value : void 0;
        } catch {
          expected = void 0;
        }
        if (expected === void 0) {
          try {
            const parsed = new URL(origin);
            expected = `${parsed.protocol}//${req.headers.host ?? parsed.host}`;
          } catch {
            expected = void 0;
          }
        }
        if (expected !== void 0 && !sameOrigin(origin, expected)) {
          sendJson(res, 403, { ok: false, error: "origin refused" });
          return false;
        }
      }
      if (method === "POST") {
        const type = String(req.headers["content-type"] ?? "").toLowerCase();
        if (!type.startsWith("application/json")) {
          sendJson(res, 415, { ok: false, error: "content-type must be application/json" });
          return false;
        }
        if (req.headers["x-dsh-agent-delegation"] !== "1") {
          sendJson(res, 403, { ok: false, error: "missing x-dsh-agent-delegation header" });
          return false;
        }
      }
      return true;
    };
    const register = (path, label, handler) => {
      const disposer = webServer.register({ kind: "exact", path, handler });
      webCtx.effect?.(() => disposer, label);
    };
    register(routes.state, `agent-delegation ${options.label} state`, (req, res) => {
      if (!guard(req, res, "GET")) return;
      void service.ensureReady().catch(() => void 0);
      sendJson(res, 200, { ok: true, snapshot: service.getSnapshot() });
    });
    register(routes.events, `agent-delegation ${options.label} events`, (req, res) => {
      if (!guard(req, res, "GET")) return;
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no"
      });
      res.write(": agent-delegation\n\n");
      clients.add(res);
      const send = (snapshot) => {
        try {
          res.write(`data: ${JSON.stringify(snapshot)}

`);
        } catch {
          clients.delete(res);
        }
      };
      send(service.getSnapshot());
      const unsubscribe = service.subscribe(send);
      const keepAlive = setInterval(() => {
        try {
          res.write(": ping\n\n");
        } catch {
        }
      }, 15e3);
      keepAlive.unref?.();
      const drop = () => {
        clearInterval(keepAlive);
        unsubscribe();
        clients.delete(res);
      };
      req.on("close", drop);
      res.on("close", drop);
      void service.ensureReady().catch(() => void 0);
    });
    register(routes.action, `agent-delegation ${options.label} action`, async (req, res) => {
      if (!guard(req, res, "POST")) return;
      try {
        const body = await readJson(req);
        const action = typeof body.action === "string" ? body.action : "";
        let snapshot;
        switch (action) {
          case "refresh":
            snapshot = await service.refresh();
            break;
          case "saveSettings": {
            const raw = typeof body.settings === "object" && body.settings !== null ? body.settings : {};
            const patch = {};
            if (typeof raw.workspace === "string") patch.workspace = raw.workspace;
            if (typeof raw.model === "string") patch.model = raw.model;
            if (typeof raw.effort === "string") patch.effort = raw.effort;
            if (typeof raw.approvalPolicy === "string") patch.approvalPolicy = raw.approvalPolicy;
            if (typeof raw.sandbox === "string") patch.sandbox = raw.sandbox;
            snapshot = await service.saveSettings(patch);
            break;
          }
          case "newThread":
            snapshot = await service.newThread();
            break;
          case "selectThread":
            snapshot = await service.selectThread(String(body.threadId ?? ""));
            break;
          case "send":
            await service.send(String(body.text ?? ""));
            snapshot = service.getSnapshot();
            break;
          case "interrupt":
            snapshot = await service.interrupt();
            break;
          case "approval":
            snapshot = await service.answerApproval(String(body.id ?? ""), String(body.choiceId ?? ""));
            break;
          default:
            sendJson(res, 400, { ok: false, error: `\u672A\u77E5\u64CD\u4F5C\uFF1A${action || "(empty)"}`, snapshot: service.getSnapshot() });
            return;
        }
        sendJson(res, 200, { ok: true, snapshot });
      } catch (error) {
        const status = error instanceof BodyTooLargeError ? 413 : 400;
        sendJson(res, status, { ok: false, error: describe3(error), snapshot: service.getSnapshot() });
      }
    });
    webCtx.effect?.(() => () => {
      for (const client of clients) {
        try {
          client.end();
        } catch {
        }
      }
      clients.clear();
    }, `agent-delegation ${options.label} clients`);
    options.logger?.info?.(`agent-delegation: ${options.label} chat routes registered`);
  });
}
function registerCodexChatRoutes(ctx, service, logger) {
  registerChatRoutes(ctx, service, { basePath: CODEX_CHAT_ROUTE_BASE, label: "Codex", ...logger === void 0 ? {} : { logger } });
}
function registerMuseChatRoutes(ctx, service, logger) {
  registerChatRoutes(ctx, service, { basePath: MUSE_CHAT_ROUTE_BASE, label: "Muse", ...logger === void 0 ? {} : { logger } });
}

// src/chat-providers.ts
var CHAT_PROVIDERS = [
  {
    id: "codex",
    enabled: (settings) => settings.codexEnabled,
    create: (settings, resolveWorkspace, logger) => new CodexChatService({
      codexCommand: settings.codexCommand,
      defaultModel: settings.codexModel,
      defaultSandbox: settings.codexSandbox,
      defaultApprovalPolicy: settings.codexApprovalPolicy,
      defaultWorkspace: settings.defaultWorkspace,
      resolveWorkspace,
      ...logger === void 0 ? {} : { logger }
    }),
    registerRoutes: (ctx, service, logger) => registerCodexChatRoutes(ctx, service, logger)
  },
  {
    id: "muse",
    enabled: (settings) => settings.museEnabled,
    create: (settings, resolveWorkspace, logger) => new MuseChatService({
      museCommand: settings.museCommand,
      defaultWorkspace: settings.defaultWorkspace,
      defaultApprovalPolicy: "onRequest",
      resolveWorkspace,
      ...logger === void 0 ? {} : { logger }
    }),
    registerRoutes: (ctx, service, logger) => registerMuseChatRoutes(ctx, service, logger)
  }
];
function resolveDshWorkspace(ctx) {
  const getters = ctx;
  let workingDirectory;
  try {
    workingDirectory = getters.get?.("workingDirectory");
    const cwd = workingDirectory?.get?.();
    if (typeof cwd === "string" && cwd.length > 0) return cwd;
  } catch {
  }
  try {
    const registry = getters.get?.("workspaceRegistry");
    const workspaces = registry?.list?.();
    if (Array.isArray(workspaces)) {
      for (const workspace of workspaces) {
        if (typeof workspace.path === "string" && workspace.path.length > 0) return workspace.path;
        const environmentId = workspace.defaultEnvironmentId;
        if (typeof environmentId === "string" && environmentId.length > 0) {
          try {
            const directory = registry?.environments?.mainDirectory?.(environmentId);
            if (typeof directory === "string" && directory.length > 0) return directory;
          } catch {
          }
        }
      }
    }
  } catch {
  }
  try {
    const directory = workingDirectory?.defaultDirectory;
    if (typeof directory === "string" && directory.length > 0) return directory;
  } catch {
  }
  return void 0;
}
function registerChatProviders(ctx, settings, logger) {
  const pluginCtx = ctx;
  if (typeof pluginCtx.inject !== "function") return [];
  const resolveWorkspace = () => resolveDshWorkspace(ctx);
  const registered = [];
  for (const provider of CHAT_PROVIDERS) {
    if (!provider.enabled(settings)) continue;
    const service = provider.create(settings, resolveWorkspace, logger);
    if (typeof pluginCtx.effect === "function") {
      pluginCtx.effect(() => () => {
        void service.dispose();
      });
    }
    provider.registerRoutes(ctx, service, logger);
    registered.push(provider.id);
  }
  return registered;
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
  registerChatProviders(ctx, settings, ctx.logger);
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
  CHAT_PROVIDERS,
  CodexAppServerClient,
  CodexChatService,
  Config,
  DEFAULT_CONFIG,
  DelegationError,
  MuseChatService,
  apply,
  approvalChoices,
  buildCodexExecArgs,
  inject,
  launchForCodexCandidate,
  name,
  parseCodexJsonl,
  registerChatProviders,
  registerChatRoutes,
  registerCodexChatRoutes,
  registerMuseChatRoutes,
  resolveCodexLaunch,
  resolveDshWorkspace,
  resolveMuseBinary,
  runCodex,
  runMuse,
  sandboxPolicyFor
};
//# sourceMappingURL=index.js.map