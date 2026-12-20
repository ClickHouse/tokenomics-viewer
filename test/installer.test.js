"use strict";

const assert = require("node:assert/strict");
const ChildProcess = require("node:child_process");
const fs = require("node:fs/promises");
const Os = require("node:os");
const Path = require("node:path");
const test = require("node:test");
const Util = require("node:util");

const execFile = Util.promisify(ChildProcess.execFile);
const root = Path.resolve(__dirname, "..");
const { RUNTIME_ID } = require("../lib/core/runtime-identity");

test("one-line installer is offline-testable, repeatable, and preserves data", async () => {
  const temporary = await fs.mkdtemp(Path.join(Os.tmpdir(), "tokenomics-installer-"));
  const home = Path.join(temporary, "home with ' quote");
  const installRoot = Path.join(home, ".local", "share", "tokenomics-viewer");
  const binDir = Path.join(home, ".local", "bin");
  const launcherConfiguration = Path.join(home, "Library", "Application Support", "Tokenomics Viewer", "tokenomics-launch.json");
  const env = {
    ...process.env,
    HOME: home,
    TOKENOMICS_SOURCE_DIR: root,
    TOKENOMICS_INSTALL_ROOT: installRoot,
    TOKENOMICS_BIN_DIR: binDir,
    TOKENOMICS_NODE_BIN: process.execPath,
    TOKENOMICS_NO_LAUNCH: "1",
    TOKENOMICS_MACOS_LAUNCHER_CONFIG: launcherConfiguration,
  };

  await fs.mkdir(Path.join(installRoot, ".install-lock"), { recursive: true });
  await fs.writeFile(Path.join(installRoot, ".install-lock", "pid"), "99999999\n");
  const first = await execFile("/bin/sh", [Path.join(root, "install.sh")], { env });
  assert.match(first.stdout, /Tokenomics Viewer installed/);
  assert.equal((await fs.lstat(Path.join(installRoot, "current"))).isSymbolicLink(), true);
  assert.equal((await fs.stat(Path.join(binDir, "tokenomics"))).mode & 0o111, 0o111);
  assert.equal((await fs.stat(Path.join(binDir, "tokenomics-launch"))).mode & 0o111, 0o111);
  assert.deepEqual(JSON.parse(await fs.readFile(launcherConfiguration, "utf8")), {
    schema: 1,
    command: Path.join(binDir, "tokenomics-launch"),
    args: [],
    runtimeId: RUNTIME_ID,
  });

  const help = await execFile(Path.join(binDir, "tokenomics-launch"), ["--help"], { env });
  assert.match(help.stdout, /ClickHouse.*default/i);
  assert.match(help.stdout, /--no-clickhouse/);
  assert.doesNotMatch(help.stdout, /reset-clickhouse-choice/);

  const dataMarker = Path.join(installRoot, "persistent-data-marker");
  await fs.writeFile(dataMarker, "keep me\n");
  const previousRelease = await fs.realpath(Path.join(installRoot, "current"));
  const second = await execFile("/bin/sh", [Path.join(root, "install.sh"), "--help"], {
    env: { ...env, TOKENOMICS_NO_LAUNCH: "0" },
  });
  assert.match(second.stdout, /ClickHouse.*default/i, "installer must forward launcher flags");
  const nextRelease = await fs.realpath(Path.join(installRoot, "current"));

  assert.notEqual(nextRelease, previousRelease);
  const launcherWrapper = await fs.readFile(Path.join(binDir, "tokenomics-launch"), "utf8");
  assert.match(launcherWrapper, /--legacy-releases-root/);
  assert.match(launcherWrapper, new RegExp(`${Path.basename(installRoot)}/releases`));
  assert.equal(await fs.readFile(dataMarker, "utf8"), "keep me\n");
  assert.equal(await fs.readFile(Path.join(nextRelease, "package.json"), "utf8"), await fs.readFile(Path.join(root, "package.json"), "utf8"));

  await fs.mkdir(Path.join(installRoot, ".install-lock"));
  await fs.writeFile(Path.join(installRoot, ".install-lock", "pid"), `${process.pid}\n`);
  await assert.rejects(
    execFile("/bin/sh", [Path.join(root, "install.sh")], { env }),
    /another installation is already running/,
  );
});

async function runInstallerWithReportedNode(version) {
  const temporary = await fs.mkdtemp(Path.join(Os.tmpdir(), "tokenomics-node-pin-"));
  const home = Path.join(temporary, "home");
  const stub = Path.join(temporary, "node");
  await fs.writeFile(stub, `#!/bin/sh
if [ "$1" = "--version" ]; then
  printf '%s\\n' '${version}'
  exit 0
fi
exit 0
`);
  await fs.chmod(stub, 0o755);
  return execFile("/bin/sh", [Path.join(root, "install.sh")], {
    env: {
      ...process.env,
      HOME: home,
      TOKENOMICS_SOURCE_DIR: root,
      TOKENOMICS_INSTALL_ROOT: Path.join(home, ".local", "share", "tokenomics-viewer"),
      TOKENOMICS_BIN_DIR: Path.join(home, ".local", "bin"),
      TOKENOMICS_NODE_BIN: stub,
      TOKENOMICS_NO_LAUNCH: "1",
      TOKENOMICS_MACOS_LAUNCHER_CONFIG: Path.join(temporary, "tokenomics-launch.json"),
    },
  });
}

test("installer pins Node.js to the CVE-2026-143945 fix", async () => {
  const installer = await fs.readFile(Path.join(root, "install.sh"), "utf8");
  const workflow = await fs.readFile(Path.join(root, ".github", "workflows", "macos.yml"), "utf8");
  const manifest = JSON.parse(await fs.readFile(Path.join(root, "package.json"), "utf8"));

  assert.match(installer, /NODE_DIST_VERSION=v26\.15\.1/);
  assert.match(installer, /NODE_MIN_VERSION=26\.15\.1/);
  assert.match(installer, /https:\/\/nodejs\.org\/dist\/\$NODE_DIST_VERSION\//);
  assert.doesNotMatch(installer, /latest-v26\.x/);
  assert.match(workflow, /node-version:\s*"26\.15\.1"/);
  assert.equal(manifest.engines.node, ">=26.15.1");
});

test("installer rejects Node.js builds affected by CVE-2026-143945", async () => {
  for (const version of ["v26.0.0", "v26.14.9", "v26.15.0", "v22.24.0", "v24.11.0"]) {
    await assert.rejects(
      runInstallerWithReportedNode(version),
      (error) => {
        assert.match(error.stderr, /TOKENOMICS_NODE_BIN must be Node\.js 26\.15\.1 or newer/);
        return true;
      },
    );
  }
});

test("installer accepts Node.js 26.15.1 and newer releases", async () => {
  for (const version of ["v26.15.1", "v26.16.0", "v27.0.0"]) {
    const result = await runInstallerWithReportedNode(version);
    assert.match(result.stdout, /Tokenomics Viewer installed/);
  }
});

async function runInstallerWithPathNode(version) {
  const temporary = await fs.mkdtemp(Path.join(Os.tmpdir(), "tokenomics-node-path-"));
  const home = Path.join(temporary, "home");
  const stubDir = Path.join(temporary, "bin");
  const curlMarker = Path.join(temporary, "curl-invoked");
  await fs.mkdir(stubDir);
  await fs.writeFile(Path.join(stubDir, "node"), `#!/bin/sh
if [ "$1" = "--version" ]; then
  printf '%s\\n' '${version}'
  exit 0
fi
exit 0
`);
  await fs.writeFile(Path.join(stubDir, "curl"), `#!/bin/sh
touch '${curlMarker}'
printf '%s\\n' 'curl blocked' >&2
exit 1
`);
  await fs.chmod(Path.join(stubDir, "node"), 0o755);
  await fs.chmod(Path.join(stubDir, "curl"), 0o755);
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${stubDir}${Path.delimiter}${process.env.PATH}`,
    TOKENOMICS_SOURCE_DIR: root,
    TOKENOMICS_INSTALL_ROOT: Path.join(home, ".local", "share", "tokenomics-viewer"),
    TOKENOMICS_BIN_DIR: Path.join(home, ".local", "bin"),
    TOKENOMICS_NO_LAUNCH: "1",
    TOKENOMICS_MACOS_LAUNCHER_CONFIG: Path.join(temporary, "tokenomics-launch.json"),
  };
  delete env.TOKENOMICS_NODE_BIN;
  return {
    curlMarker,
    result: execFile("/bin/sh", [Path.join(root, "install.sh")], { env }),
  };
}

test("installer replaces a vulnerable Node.js on PATH with 26.15.1", async () => {
  const { curlMarker, result } = await runInstallerWithPathNode("v26.15.0");
  await assert.rejects(result, (error) => {
    assert.match(error.stderr, /curl blocked/);
    return true;
  });
  assert.equal(await fs.access(curlMarker).then(() => true, () => false), true);
});

test("installer keeps a patched Node.js on PATH and does not download", async () => {
  const { curlMarker, result } = await runInstallerWithPathNode("v26.15.1");
  const installed = await result;
  assert.match(installed.stdout, /Tokenomics Viewer installed/);
  assert.equal(await fs.access(curlMarker).then(() => true, () => false), false);
});
