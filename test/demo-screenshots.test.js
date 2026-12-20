"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const Path = require("node:path");
const test = require("node:test");
const { generateDemoSessions, parseArgs, startDemoServer } = require("../scripts/render-demo-screenshots");

function collectRelativeFiles(rootDir, currentDir = rootDir) {
  const results = [];
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = Path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectRelativeFiles(rootDir, fullPath));
    } else {
      results.push([Path.relative(rootDir, fullPath), fs.readFileSync(fullPath, "utf8")]);
    }
  }
  return results.sort((a, b) => a[0].localeCompare(b[0]));
}

function tempDir(t) {
  const dir = fs.mkdtempSync(Path.join(os.tmpdir(), "tokenomics-demo-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("generateDemoSessions produces deterministic sanitized sessions", (t) => {
  const dirA = tempDir(t);
  const dirB = tempDir(t);
  const summaryA = generateDemoSessions(dirA);
  const summaryB = generateDemoSessions(dirB);
  assert.equal(summaryA.sessions, 69);
  assert.equal(summaryA.totalTurns, 1153);
  assert.deepEqual({ ...summaryA, homeDir: "" }, { ...summaryB, homeDir: "" });
  assert.deepEqual(collectRelativeFiles(dirA), collectRelativeFiles(dirB));
});

test("generateDemoSessions refuses to overwrite an existing directory", (t) => {
  const dir = tempDir(t);
  const file = Path.join(dir, "existing.txt");
  fs.writeFileSync(file, "keep");
  assert.throws(() => generateDemoSessions(dir), /must be empty/);
  assert.equal(fs.readFileSync(file, "utf8"), "keep");
});

test("demo sync and refresh only read generated sessions and use temporary SQLite", async (t) => {
  const dir = tempDir(t);
  generateDemoSessions(Path.join(dir, "home"));
  const outside = Path.join(dir, "desktop", ".claude", "projects", "outside");
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(Path.join(outside, "outside.jsonl"), JSON.stringify({
    type: "assistant",
    cwd: "/outside",
    timestamp: "2026-11-30T01:00:00Z",
    message: { id: "outside", role: "assistant", model: "claude-sonnet-4-6", usage: { input_tokens: 10, output_tokens: 4 } },
  }) + "\n");
  const env = { CLAUDE_DESKTOP_SESSIONS_DIR: Path.join(dir, "desktop"), TOKENOMICS_DB_ENGINE: "invalid" };
  for (const [name, value] of Object.entries(env)) {
    const original = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (original === undefined) delete process.env[name];
      else process.env[name] = original;
    });
  }

  const server = await startDemoServer(dir);
  try {
    const checkReport = async () => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/report`);
      assert.equal(response.status, 200);
      const report = await response.json();
      assert.equal(report.sources.parseErrors, 0);
      assert.equal(report.sessions.length, 69);
      assert.equal(report.total.requests, 1153);
      assert.equal(report.total.unpricedRequests, 0);
      assert.deepEqual(Object.keys(report.projects).sort(), [
        "/workspace/dashboard-ui",
        "/workspace/metrics-ingest",
        "/workspace/query-planner",
        "/workspace/release-scripts",
      ]);
    };
    await checkReport();
    assert.ok(server.syncController.start().started);
    const sync = await server.syncController.waitForIdle();
    assert.equal(sync.state, "succeeded");
    assert.equal(sync.result.engine, "sqlite");
    await checkReport();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("demo server rejects an occupied port without visiting the other page", async (t) => {
  const dir = tempDir(t);
  generateDemoSessions(Path.join(dir, "home"), { days: 1 });
  let requests = 0;
  const other = http.createServer((_request, response) => {
    requests += 1;
    response.end("unrelated");
  });
  await new Promise((resolve, reject) => {
    other.once("error", reject);
    other.listen(0, "127.0.0.1", resolve);
  });
  try {
    await assert.rejects(startDemoServer(dir, other.address().port), { code: "EADDRINUSE" });
    assert.equal(requests, 0);
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
});

test("render-demo-screenshots parseArgs validates defaults and flags", () => {
  const defaults = parseArgs([], {});
  assert.equal(defaults.view, "analyst");
  assert.equal(defaults.serveOnly, false);

  const custom = parseArgs([
    "--view", "overview",
    "--end-date", "2026-12-01",
    "--serve-only",
    "--port", "8795",
  ], {});
  assert.equal(custom.view, "overview");
  assert.equal(custom.serveOnly, true);
  assert.equal(custom.port, 8795);

  assert.throws(() => parseArgs(["--view", "unknown"], {}), /--view/);
  for (const flag of ["--db-engine", "--clickhouse-url", "--clickhouse-database"]) {
    assert.throws(() => parseArgs([flag, "marker"], {}), /Unknown argument/);
    assert.throws(() => parseArgs([`${flag}=marker`], {}), (error) => {
      assert.match(error.message, /Unknown argument/);
      assert.doesNotMatch(error.message, /marker/);
      return true;
    });
  }
});
