#!/usr/bin/env node
"use strict";

const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const Path = require("node:path");

const REPO_ROOT = Path.resolve(__dirname, "..");
const APP_PATH = Path.join(REPO_ROOT, "app.js");
const DEFAULT_OUTPUT = Path.join(REPO_ROOT, "docs/images/analyst-dashboard.png");
const DEFAULT_END_DATE = "2026-12-01";
const DEFAULT_SEED = 20261201;
const DEFAULT_DAYS = 15;
const DEFAULT_VIEWPORT = { width: 1440, height: 960 };
const HOST_SESSION_ENV_VARS = [
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CONFIG_DIRS",
  "CODEX_HOME",
  "OMP_HOME",
  "GEMINI_TMP_DIR",
  "QWEN_DATA_DIR",
];

const PROJECTS = [
  {
    name: "query-planner",
    cwd: "/workspace/query-planner",
    claudeSlug: "-workspace-query-planner",
    weight: 0.42,
    claudeModels: ["claude-opus-5-5", "claude-opus-5-5", "claude-sonnet-5-5"],
    codexModels: ["gpt-6.1-sol", "gpt-6.1-sol", "gpt-6-sol"],
    efforts: ["high", "high", "medium"],
    fastChance: 0.14,
  },
  {
    name: "metrics-ingest",
    cwd: "/workspace/metrics-ingest",
    claudeSlug: "-workspace-metrics-ingest",
    weight: 0.27,
    claudeModels: ["claude-sonnet-5-5", "claude-sonnet-5-5", "claude-opus-5-5"],
    codexModels: ["gpt-6.1-sol", "gpt-6-sol"],
    efforts: ["high", "medium", "medium"],
    fastChance: 0.08,
  },
  {
    name: "dashboard-ui",
    cwd: "/workspace/dashboard-ui",
    claudeSlug: "-workspace-dashboard-ui",
    weight: 0.19,
    claudeModels: ["claude-sonnet-5-5", "claude-haiku-5-5"],
    codexModels: ["gpt-6-sol", "gpt-6-luna"],
    efforts: ["medium", "low"],
    fastChance: 0.04,
  },
  {
    name: "release-scripts",
    cwd: "/workspace/release-scripts",
    claudeSlug: "-workspace-release-scripts",
    weight: 0.12,
    claudeModels: ["claude-haiku-5-5", "claude-sonnet-5-5"],
    codexModels: ["gpt-6-luna", "gpt-6-sol"],
    efforts: ["low", "medium"],
    fastChance: 0.0,
  },
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deterministicUuid(rand) {
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Math.floor(rand() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function resolveEndDate(value) {
  if (!value || value === "today") {
    return new Date().toISOString().slice(0, 10);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`--end-date must be YYYY-MM-DD or "today", got: ${value}`);
  }
  return value;
}

function generateDemoSessions(homeDir, options = {}) {
  const seed = Number.isInteger(options.seed) ? options.seed : DEFAULT_SEED;
  const days = Number.isInteger(options.days) && options.days > 0 ? options.days : DEFAULT_DAYS;
  const endDate = resolveEndDate(options.endDate || DEFAULT_END_DATE);

  const rand = mulberry32(seed);
  const idRand = mulberry32(seed ^ 0x9e3779b9);
  const randInt = (min, max) => Math.floor(rand() * (max - min + 1)) + min;
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const iso = (ms) => new Date(ms).toISOString();

  fs.rmSync(homeDir, { recursive: true, force: true });
  fs.mkdirSync(homeDir, { recursive: true });

  function writeClaudeSession(project, startMs, turns) {
    const sessionId = deterministicUuid(idRand);
    const dir = Path.join(homeDir, ".claude", "projects", project.claudeSlug);
    fs.mkdirSync(dir, { recursive: true });
    const file = Path.join(dir, `${sessionId}.jsonl`);
    const model = pick(project.claudeModels);
    const isFast = rand() < project.fastChance && model === "claude-opus-5-5";
    const lines = [];
    let ts = startMs;
    let contextSize = randInt(12_000, 28_000);

    for (let i = 0; i < turns; i += 1) {
      ts += randInt(25, 130) * 1000;
      const isCacheWarm = i > 0;
      const freshInput = randInt(600, 3_800);
      const cacheRead = isCacheWarm ? Math.floor(contextSize * (0.78 + rand() * 0.18)) : 0;
      const cacheCreate5m = isCacheWarm ? randInt(1_200, 6_500) : Math.floor(contextSize * 0.9);
      const cacheCreate1h = i === 0 && rand() < 0.25 ? randInt(4_000, 14_000) : 0;
      const output = model.includes("haiku") ? randInt(280, 1_400) : randInt(650, 3_400);
      const thinking = model.includes("opus")
        ? Math.floor(output * (0.28 + rand() * 0.22))
        : model.includes("sonnet")
          ? Math.floor(output * (0.14 + rand() * 0.14))
          : 0;

      contextSize = Math.min(165_000, contextSize + freshInput + Math.floor(output * 0.7));

      const record = {
        type: "assistant",
        sessionId,
        timestamp: iso(ts),
        requestId: `req_${sessionId.slice(0, 8)}_${String(i + 1).padStart(3, "0")}`,
        cwd: project.cwd,
        message: {
          id: `msg_${sessionId.slice(0, 8)}_${i + 1}`,
          model,
          role: "assistant",
          content: [
            {
              type: "text",
              text: "x".repeat(Math.min(4000, Math.max(120, Math.floor((output - thinking) * 3.6)))),
            },
          ],
          usage: {
            input_tokens: freshInput,
            cache_creation_input_tokens: cacheCreate5m + cacheCreate1h,
            cache_creation: {
              ephemeral_5m_input_tokens: cacheCreate5m,
              ephemeral_1h_input_tokens: cacheCreate1h,
            },
            cache_read_input_tokens: cacheRead,
            output_tokens: output,
            output_tokens_details: thinking > 0 ? { thinking_tokens: thinking } : undefined,
            speed: isFast ? "fast" : "standard",
          },
        },
      };
      lines.push(JSON.stringify(record));
    }

    fs.writeFileSync(file, `${lines.join("\n")}\n`);
    return turns;
  }

  function writeCodexSession(project, startMs, turns, rateState) {
    const sessionId = deterministicUuid(idRand);
    const d = new Date(startMs);
    const yyyy = String(d.getUTCFullYear());
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");
    const dir = Path.join(homeDir, ".codex", "sessions", yyyy, mm, dd);
    fs.mkdirSync(dir, { recursive: true });
    const file = Path.join(
      dir,
      `rollout-${yyyy}-${mm}-${dd}T${String(d.getUTCHours()).padStart(2, "0")}-${sessionId.slice(0, 8)}.jsonl`,
    );

    const model = pick(project.codexModels);
    const effort = pick(project.efforts);
    const isFast = rand() < project.fastChance && model === "gpt-6.1-sol";
    const lines = [];
    let ts = startMs;

    lines.push(JSON.stringify({
      type: "session_meta",
      timestamp: iso(ts),
      payload: {
        id: sessionId,
        cwd: project.cwd,
        model_provider: "openai",
        model,
      },
    }));

    if (isFast) {
      ts += 1000;
      lines.push(JSON.stringify({
        type: "event_msg",
        timestamp: iso(ts),
        payload: {
          type: "thread_settings_applied",
          thread_settings: { model, service_tier: "fast" },
        },
      }));
    }

    let totInput = 0;
    let totCached = 0;
    let totOutput = 0;
    let totReasoning = 0;
    let contextSize = randInt(16_000, 36_000);

    for (let i = 0; i < turns; i += 1) {
      ts += randInt(20, 110) * 1000;
      const turnId = deterministicUuid(idRand);
      lines.push(JSON.stringify({
        type: "turn_context",
        timestamp: iso(ts),
        payload: {
          turn_id: turnId,
          cwd: project.cwd,
          model,
          effort,
        },
      }));

      ts += randInt(4, 18) * 1000;
      const cached = i === 0 ? randInt(0, 4_000) : Math.floor(contextSize * (0.72 + rand() * 0.2));
      const fresh = randInt(1_400, 7_500);
      const input = cached + fresh;
      const output = model === "gpt-6-luna" ? randInt(300, 1_500) : randInt(700, 3_600);
      const reasoning = effort === "high"
        ? Math.floor(output * (0.35 + rand() * 0.2))
        : effort === "medium"
          ? Math.floor(output * (0.18 + rand() * 0.14))
          : Math.floor(output * 0.06);

      totInput += input;
      totCached += cached;
      totOutput += output;
      totReasoning += reasoning;
      contextSize = Math.min(180_000, contextSize + fresh + Math.floor(output * 0.6));

      const tsSec = Math.floor(ts / 1000);
      if (tsSec >= rateState.primaryReset) {
        rateState.primaryReset = tsSec + 5 * 3600;
        rateState.primaryUsed = randInt(2, 8);
      } else {
        rateState.primaryUsed = Math.min(96, rateState.primaryUsed + (effort === "high" ? 1.4 : 0.7));
      }
      if (tsSec >= rateState.secondaryReset) {
        rateState.secondaryReset = tsSec + 7 * 86400;
        rateState.secondaryUsed = randInt(4, 12);
      } else {
        rateState.secondaryUsed = Math.min(92, rateState.secondaryUsed + (effort === "high" ? 0.35 : 0.18));
      }

      lines.push(JSON.stringify({
        type: "event_msg",
        timestamp: iso(ts),
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: input,
              cached_input_tokens: cached,
              output_tokens: output,
              reasoning_output_tokens: reasoning,
            },
            total_token_usage: {
              input_tokens: totInput,
              cached_input_tokens: totCached,
              output_tokens: totOutput,
              reasoning_output_tokens: totReasoning,
            },
            model_context_window: 256_000,
          },
          rate_limits: {
            limit_id: "codex",
            limit_name: "Codex",
            plan_type: "pro",
            primary: {
              used_percent: Number(rateState.primaryUsed.toFixed(1)),
              window_minutes: 300,
              resets_at: rateState.primaryReset,
            },
            secondary: {
              used_percent: Number(rateState.secondaryUsed.toFixed(1)),
              window_minutes: 10080,
              resets_at: rateState.secondaryReset,
            },
          },
        },
      }));

      lines.push(JSON.stringify({
        type: "response_item",
        timestamp: iso(ts + 500),
        payload: {
          type: "message",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text: "y".repeat(Math.min(3500, Math.max(120, Math.floor((output - reasoning) * 3.5)))),
            },
          ],
        },
      }));
    }

    fs.writeFileSync(file, `${lines.join("\n")}\n`);
    return turns;
  }

  const endDayMs = Date.parse(`${endDate}T00:00:00.000Z`);
  const startDayMs = endDayMs - (days - 1) * 86400 * 1000;
  const rateState = {
    primaryReset: Math.floor(startDayMs / 1000) + 5 * 3600,
    primaryUsed: 4,
    secondaryReset: Math.floor(startDayMs / 1000) + 7 * 86400,
    secondaryUsed: 8,
  };

  let claudeTurns = 0;
  let codexTurns = 0;
  let sessions = 0;

  for (let day = 0; day < days; day += 1) {
    const dayMs = startDayMs + day * 86400 * 1000;
    const dow = new Date(dayMs).getUTCDay();
    const isWeekend = dow === 0 || dow === 6;
    const isLastDay = day === days - 1;
    const sprintBoost = [2, 7, 8, 13].includes(day) ? 1.45 : 1.0;
    const blocks = isWeekend ? randInt(1, 2) : isLastDay ? 4 : Math.round(randInt(4, 7) * sprintBoost);
    const slots = isLastDay
      ? [9, 11, 14, 17]
      : [8.5, 10, 11.5, 13.5, 15, 16.5, 18, 20, 21.5];

    for (let b = 0; b < blocks; b += 1) {
      const slotHour = slots[b % slots.length] + rand() * 0.6;
      const startMs = dayMs + Math.floor(slotHour * 3600 * 1000);
      const r = rand();
      let acc = 0;
      let project = PROJECTS[0];
      for (const p of PROJECTS) {
        acc += p.weight;
        if (r <= acc) {
          project = p;
          break;
        }
      }
      const turns = isWeekend ? randInt(6, 14) : randInt(10, 26);
      if (rand() < 0.56) {
        claudeTurns += writeClaudeSession(project, startMs, turns);
      } else {
        codexTurns += writeCodexSession(project, startMs, turns, rateState);
      }
      sessions += 1;
    }
  }

  return {
    homeDir,
    startDate: new Date(startDayMs).toISOString().slice(0, 10),
    endDate,
    sessions,
    claudeTurns,
    codexTurns,
    totalTurns: claudeTurns + codexTurns,
  };
}

function printHelp() {
  process.stdout.write(`Render deterministic Tokenomics Viewer screenshots from synthetic session logs.

Usage:
  node scripts/render-demo-screenshots.js [options]

Options:
  --output <path>              Analyst screenshot path (default: docs/images/analyst-dashboard.png)
  --overview-output <path>     Optional Overview screenshot path
  --view <analyst|overview>    Primary view for --output (default: analyst)
  --db-engine <auto|clickhouse|sqlite>
                               Storage engine for demo sync (default: auto)
  --clickhouse-url <url>       Reuse an existing ClickHouse HTTP endpoint
  --clickhouse-database <name> ClickHouse database name (default: tokenomics_demo)
  --end-date <YYYY-MM-DD|today>
                               Final date of the 15-day synthetic dataset (default: ${DEFAULT_END_DATE})
  --seed <int>                 PRNG seed for synthetic sessions (default: ${DEFAULT_SEED})
  --port <port>                Loopback port for the temporary webserver (default: auto, or 8795 with --serve-only)
  --playwright-module <path>   Path to an installed playwright module (or set PLAYWRIGHT_MODULE)
  --serve-only                 Sync demo data, start the dashboard, and keep running until Ctrl+C
  --keep-temp                  Keep the temporary synthetic dataset and database directory on exit
  -h, --help                   Show this help
`);
}

function parseArgs(argv, env = process.env) {
  const options = {
    output: DEFAULT_OUTPUT,
    overviewOutput: null,
    view: "analyst",
    dbEngine: "auto",
    clickhouseUrl: null,
    clickhouseDatabase: "tokenomics_demo",
    endDate: DEFAULT_END_DATE,
    seed: DEFAULT_SEED,
    port: null,
    playwrightModule: env.PLAYWRIGHT_MODULE || null,
    serveOnly: false,
    keepTemp: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    if (arg === "-h" || arg === "--help") options.help = true;
    else if (arg === "--output") options.output = Path.resolve(next());
    else if (arg === "--overview-output") options.overviewOutput = Path.resolve(next());
    else if (arg === "--view") options.view = next();
    else if (arg === "--db-engine") options.dbEngine = next();
    else if (arg === "--clickhouse-url") options.clickhouseUrl = next();
    else if (arg === "--clickhouse-database") options.clickhouseDatabase = next();
    else if (arg === "--end-date") options.endDate = next();
    else if (arg === "--seed") options.seed = Number(next());
    else if (arg === "--port") options.port = Number(next());
    else if (arg === "--playwright-module") options.playwrightModule = Path.resolve(next());
    else if (arg === "--serve-only") options.serveOnly = true;
    else if (arg === "--keep-temp") options.keepTemp = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }

  if (!["analyst", "overview"].includes(options.view)) {
    throw new Error("--view must be analyst or overview");
  }
  if (!["auto", "clickhouse", "sqlite"].includes(options.dbEngine)) {
    throw new Error("--db-engine must be auto, clickhouse, or sqlite");
  }
  if (!Number.isInteger(options.seed)) {
    throw new Error("--seed must be an integer");
  }
  if (options.port !== null && (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535)) {
    throw new Error("--port must be an integer between 1 and 65535");
  }
  return options;
}

function cleanChildEnv() {
  const env = { ...process.env };
  for (const key of HOST_SESSION_ENV_VARS) delete env[key];
  return env;
}

function commandExists(name) {
  const result = spawnSync(name, ["--version"], { stdio: "ignore" });
  return result.status === 0;
}

function reserveFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function httpGetOk(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 300);
    });
    req.on("error", () => resolve(false));
    req.setTimeout(1500, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForUrl(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await httpGetOk(url)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function runSyncOrThrow(cmd, args, opts = {}) {
  const result = spawnSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  });
  if (result.status !== 0) {
    const stderr = (result.stderr || "").trim();
    const stdout = (result.stdout || "").trim();
    throw new Error(`${cmd} ${args.join(" ")} failed (exit ${result.status})\n${stderr || stdout}`);
  }
  return result;
}

function resolvePlaywright(explicitPath) {
  const candidates = explicitPath ? [explicitPath] : ["playwright"];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch {
      // Try next candidate.
    }
  }
  const setupHint = [
    "Playwright is required to capture screenshots, and this repository keeps zero npm dependencies.",
    "Install Playwright in a scratch directory and pass PLAYWRIGHT_MODULE:",
    "",
    "  mkdir -p /tmp/tokenomics-playwright",
    "  npm --prefix /tmp/tokenomics-playwright install playwright",
    "  /tmp/tokenomics-playwright/node_modules/.bin/playwright install chromium",
    "  PLAYWRIGHT_MODULE=/tmp/tokenomics-playwright/node_modules/playwright node scripts/render-demo-screenshots.js",
    "",
    "Or run with --serve-only to open the synthetic demo dashboard in your own browser.",
  ].join("\n");
  throw new Error(setupHint);
}

async function captureScreenshots(playwright, url, options) {
  const browser = await playwright.chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: DEFAULT_VIEWPORT,
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "networkidle" });
    await page.waitForTimeout(1200);

    const takeOverview = async (dest) => {
      fs.mkdirSync(Path.dirname(dest), { recursive: true });
      await page.getByRole("button", { name: /^overview$/i }).first().click();
      await page.waitForTimeout(600);
      await page.screenshot({ path: dest, fullPage: true });
    };

    const takeAnalyst = async (dest) => {
      fs.mkdirSync(Path.dirname(dest), { recursive: true });
      await page.getByRole("button", { name: /^analyst$/i }).first().click();
      await page.waitForTimeout(1000);
      await page.screenshot({ path: dest, fullPage: true });
    };

    if (options.overviewOutput) {
      await takeOverview(options.overviewOutput);
    }
    if (options.view === "overview") {
      await takeOverview(options.output);
    } else {
      await takeAnalyst(options.output);
    }
  } finally {
    await browser.close();
  }
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    printHelp();
    return;
  }

  let playwright = null;
  if (!options.serveOnly) {
    playwright = resolvePlaywright(options.playwrightModule);
  }

  const tempDir = fs.mkdtempSync(Path.join(os.tmpdir(), "tokenomics-demo-render-"));
  const demoHome = Path.join(tempDir, "home");
  const chDir = Path.join(tempDir, "ch");
  const sqlitePath = Path.join(tempDir, "demo.sqlite");
  const childEnv = cleanChildEnv();

  let engine = options.dbEngine;
  if (engine === "auto") {
    engine = options.clickhouseUrl || commandExists("chctl") ? "clickhouse" : "sqlite";
  }

  let startedChctl = false;
  let clickhouseUrl = options.clickhouseUrl;
  let webProcess = null;
  let succeeded = false;

  const stopResources = () => {
    if (webProcess && !webProcess.killed) {
      webProcess.kill("SIGTERM");
    }
    if (startedChctl) {
      spawnSync("chctl", ["local", "server", "stop", "tokenomics-demo-render"], {
        cwd: chDir,
        stdio: "ignore",
      });
    }
  };

  try {
    const summary = generateDemoSessions(demoHome, {
      endDate: options.endDate,
      seed: options.seed,
    });
    process.stdout.write(
      `Generated ${summary.sessions} synthetic sessions (${summary.totalTurns} turns, ${summary.startDate} to ${summary.endDate}) in ${demoHome}\n`,
    );

    const storageArgs = [];
    if (engine === "clickhouse") {
      if (!clickhouseUrl) {
        if (!commandExists("chctl")) {
          throw new Error("chctl is not installed; install clickhousectl or pass --db-engine sqlite");
        }
        fs.mkdirSync(chDir, { recursive: true });
        const chHttpPort = await reserveFreePort();
        const chTcpPort = await reserveFreePort();
        runSyncOrThrow(
          "chctl",
          [
            "local",
            "server",
            "start",
            "tokenomics-demo-render",
            "--http-port",
            String(chHttpPort),
            "--tcp-port",
            String(chTcpPort),
          ],
          { cwd: chDir, env: childEnv },
        );
        startedChctl = true;
        clickhouseUrl = `http://127.0.0.1:${chHttpPort}`;
        await waitForUrl(`${clickhouseUrl}/ping`);
      }
      storageArgs.push(
        "--db-engine",
        "clickhouse",
        "--clickhouse-url",
        clickhouseUrl,
        "--clickhouse-database",
        options.clickhouseDatabase,
        "--clickhouse-reset",
      );
    } else {
      storageArgs.push("--db-engine", "sqlite", "--db", sqlitePath);
    }

    const commonHomeArgs = [
      "--home",
      demoHome,
      "--codex-home",
      Path.join(demoHome, ".codex"),
      "--omp-home",
      Path.join(demoHome, ".omp"),
    ];

    process.stdout.write(`Syncing synthetic dataset into ${engine}...\n`);
    runSyncOrThrow(
      process.execPath,
      [APP_PATH, "--sync", "--no-progress", ...storageArgs, ...commonHomeArgs],
      { env: childEnv },
    );

    const webPort = options.port || (options.serveOnly ? 8795 : await reserveFreePort());
    const serveStorageArgs = storageArgs.filter((arg) => arg !== "--clickhouse-reset");
    webProcess = spawn(
      process.execPath,
      [
        APP_PATH,
        "--webserver",
        "--no-sync",
        "--host",
        "127.0.0.1",
        "--port",
        String(webPort),
        ...serveStorageArgs,
        ...commonHomeArgs,
      ],
      {
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    const webLogs = [];
    webProcess.stdout.on("data", (chunk) => webLogs.push(chunk.toString()));
    webProcess.stderr.on("data", (chunk) => webLogs.push(chunk.toString()));

    const url = `http://127.0.0.1:${webPort}/`;
    try {
      await waitForUrl(url);
    } catch (error) {
      throw new Error(`${error.message}\nWebserver output:\n${webLogs.join("")}`);
    }

    if (options.serveOnly) {
      process.stdout.write(`Demo dashboard running at ${url} (${engine})\n`);
      process.stdout.write("Press Ctrl+C to stop.\n");
      await new Promise((resolve) => {
        process.once("SIGINT", resolve);
        process.once("SIGTERM", resolve);
      });
      succeeded = true;
      return;
    }

    await captureScreenshots(playwright, url, options);
    process.stdout.write(`Wrote ${options.output}\n`);
    if (options.overviewOutput) {
      process.stdout.write(`Wrote ${options.overviewOutput}\n`);
    }
    succeeded = true;
  } finally {
    stopResources();
    if (succeeded && !options.keepTemp) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } else if (!succeeded) {
      process.stderr.write(`Preserved temporary demo files for inspection at ${tempDir}\n`);
    } else if (options.keepTemp) {
      process.stdout.write(`Kept temporary demo files at ${tempDir}\n`);
    }
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_DAYS,
  DEFAULT_END_DATE,
  DEFAULT_OUTPUT,
  DEFAULT_SEED,
  generateDemoSessions,
  parseArgs,
};
