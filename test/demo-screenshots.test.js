"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const Path = require("node:path");
const test = require("node:test");
const { buildReport } = require("../app");
const { generateDemoSessions, parseArgs } = require("../scripts/render-demo-screenshots");
const { defaultOptions } = require("./support/fixtures");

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

test("generateDemoSessions produces deterministic sanitized sessions with zero parse errors", async () => {
  const dirA = fs.mkdtempSync(Path.join(os.tmpdir(), "tokenomics-demo-a-"));
  const dirB = fs.mkdtempSync(Path.join(os.tmpdir(), "tokenomics-demo-b-"));
  try {
    const summaryA = generateDemoSessions(dirA);
    const summaryB = generateDemoSessions(dirB);

    assert.equal(summaryA.sessions, 69);
    assert.equal(summaryA.totalTurns, 1153);
    assert.deepEqual(
      { ...summaryA, homeDir: "" },
      { ...summaryB, homeDir: "" },
    );
    assert.deepEqual(collectRelativeFiles(dirA), collectRelativeFiles(dirB));

    const report = await buildReport(defaultOptions({
      home: dirA,
      codexHome: Path.join(dirA, ".codex"),
      ompHome: Path.join(dirA, ".omp"),
      source: "all",
      progress: false,
    }));

    assert.equal(report.sources.parseErrors, 0);
    assert.equal(report.total.requests, 1153);
    assert.equal(report.total.unpricedRequests, 0);
    assert.deepEqual(
      Object.keys(report.projects).sort(),
      [
        "/workspace/dashboard-ui",
        "/workspace/metrics-ingest",
        "/workspace/query-planner",
        "/workspace/release-scripts",
      ],
    );
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test("render-demo-screenshots parseArgs validates defaults and flags", () => {
  const defaults = parseArgs([], {});
  assert.equal(defaults.view, "analyst");
  assert.equal(defaults.dbEngine, "auto");
  assert.equal(defaults.serveOnly, false);

  const custom = parseArgs([
    "--view", "overview",
    "--db-engine", "sqlite",
    "--end-date", "2026-12-01",
    "--serve-only",
    "--port", "8795",
  ], {});
  assert.equal(custom.view, "overview");
  assert.equal(custom.dbEngine, "sqlite");
  assert.equal(custom.serveOnly, true);
  assert.equal(custom.port, 8795);

  assert.throws(() => parseArgs(["--view", "unknown"], {}), /--view/);
  assert.throws(() => parseArgs(["--db-engine", "postgres"], {}), /--db-engine/);
});
