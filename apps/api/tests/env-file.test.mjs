// Unit tests for the local environment-file loader (Phase 4.2.3.1).
//
// The loader decides where the API finds its local `.env` and guarantees that a
// deployment-provided (or test-provided) variable always wins. `env-file.ts` does
// not import Nest, so Node's type stripping loads the TypeScript source directly.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  ENV_FILE_OVERRIDE_VARIABLE,
  findLocalEnvFile,
  loadEnvironmentFile,
} from "../src/common/env-file.ts";

/** Creates a throwaway directory tree; the caller removes it in `finally`. */
function createTree(entries) {
  const root = mkdtempSync(join(tmpdir(), "lp-env-"));

  for (const [relativePath, content] of Object.entries(entries)) {
    const target = join(root, relativePath);

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }

  return root;
}

function clearProbeKeys(...keys) {
  for (const key of keys) {
    delete process.env[key];
  }
}

// A developer may export `API_ENV_FILE` in their shell. Every case below decides
// the override itself, so the ambient value is removed for the run and restored
// afterwards; otherwise "no local file" would silently load someone else's file.
const ambientEnvFileName = process.env[ENV_FILE_OVERRIDE_VARIABLE] ?? null;

test.beforeEach(() => {
  delete process.env[ENV_FILE_OVERRIDE_VARIABLE];
});

test.after(() => {
  if (ambientEnvFileName !== null) {
    process.env[ENV_FILE_OVERRIDE_VARIABLE] = ambientEnvFileName;
  }
});

test("a process variable is never overwritten by a local file", () => {
  const root = createTree({
    ".env": "LP_ENV_PROBE=from-file\nLP_ENV_PROBE_ONLY_IN_FILE=from-file\n",
  });

  process.env.LP_ENV_PROBE = "from-process";
  delete process.env.LP_ENV_PROBE_ONLY_IN_FILE;

  try {
    const loaded = loadEnvironmentFile({ cwd: root, nodeEnv: "development" });

    assert.equal(loaded?.path, join(root, ".env"));
    // Deployment/test configuration wins over the file.
    assert.equal(process.env.LP_ENV_PROBE, "from-process");
    // The file fills only what the process did not define.
    assert.equal(process.env.LP_ENV_PROBE_ONLY_IN_FILE, "from-file");
    assert.deepEqual(loaded.appliedKeys, ["LP_ENV_PROBE_ONLY_IN_FILE"]);
  } finally {
    clearProbeKeys("LP_ENV_PROBE", "LP_ENV_PROBE_ONLY_IN_FILE");
    rmSync(root, { recursive: true, force: true });
  }
});

test("quoted values, comments and blank lines are handled", () => {
  const root = createTree({
    ".env": [
      "# a comment",
      "",
      "LP_ENV_QUOTED='hello world'",
      "LP_ENV_PLAIN=value-with-hyphen",
      "",
    ].join("\n"),
  });

  clearProbeKeys("LP_ENV_QUOTED", "LP_ENV_PLAIN");

  try {
    loadEnvironmentFile({ cwd: root, nodeEnv: "development" });

    assert.equal(process.env.LP_ENV_QUOTED, "hello world");
    assert.equal(process.env.LP_ENV_PLAIN, "value-with-hyphen");
  } finally {
    clearProbeKeys("LP_ENV_QUOTED", "LP_ENV_PLAIN");
    rmSync(root, { recursive: true, force: true });
  }
});

test("production and test never read a local environment file", () => {
  const root = createTree({ ".env": "LP_ENV_PROBE=from-file\n" });

  delete process.env.LP_ENV_PROBE;

  try {
    assert.equal(loadEnvironmentFile({ cwd: root, nodeEnv: "production" }), null);
    assert.equal(loadEnvironmentFile({ cwd: root, nodeEnv: "test" }), null);
    assert.equal(process.env.LP_ENV_PROBE, undefined);
    // A local development run still picks it up.
    assert.notEqual(loadEnvironmentFile({ cwd: root, nodeEnv: "development" }), null);
  } finally {
    clearProbeKeys("LP_ENV_PROBE");
    rmSync(root, { recursive: true, force: true });
  }
});

test("discovery walks up to the workspace root and stops there", () => {
  const outside = createTree({
    ".env": "LP_ENV_OUTSIDE=should-never-load\n",
    "workspace/pnpm-workspace.yaml": "packages:\n  - apps/*\n",
    "workspace/apps/api/package.json": "{}\n",
  });
  const workspaceRoot = join(outside, "workspace");
  const apiDir = join(workspaceRoot, "apps", "api");

  try {
    // No `.env` inside the workspace: the walk stops at the marker instead of
    // reading the unrelated file one level above it.
    assert.equal(findLocalEnvFile(apiDir), null);
    assert.equal(loadEnvironmentFile({ cwd: apiDir, nodeEnv: "development" }), null);
    assert.equal(process.env.LP_ENV_OUTSIDE, undefined);

    writeFileSync(
      join(workspaceRoot, ".env"),
      "LP_ENV_WORKSPACE=from-workspace\n",
      "utf8",
    );

    assert.equal(findLocalEnvFile(apiDir), join(workspaceRoot, ".env"));

    const loaded = loadEnvironmentFile({ cwd: apiDir, nodeEnv: "development" });

    assert.equal(loaded?.path, join(workspaceRoot, ".env"));
    assert.equal(process.env.LP_ENV_WORKSPACE, "from-workspace");
  } finally {
    clearProbeKeys("LP_ENV_OUTSIDE", "LP_ENV_WORKSPACE");
    rmSync(outside, { recursive: true, force: true });
  }
});

test("an explicit API_ENV_FILE must exist", () => {
  const root = createTree({ ".env": "LP_ENV_PROBE=from-file\n" });
  const missing = join(root, "does-not-exist.env");

  try {
    assert.throws(
      () =>
        loadEnvironmentFile({
          cwd: root,
          nodeEnv: "production",
          env: { [ENV_FILE_OVERRIDE_VARIABLE]: missing },
        }),
      /API_ENV_FILE points at .*does-not-exist\.env, which does not exist/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an explicit API_ENV_FILE is loaded even in test and production", () => {
  const root = createTree({ "custom.env": "LP_ENV_EXPLICIT=from-custom-file\n" });

  delete process.env.LP_ENV_EXPLICIT;

  try {
    const loaded = loadEnvironmentFile({
      cwd: root,
      nodeEnv: "production",
      env: { [ENV_FILE_OVERRIDE_VARIABLE]: "custom.env" },
    });

    assert.equal(loaded?.path, join(root, "custom.env"));
    assert.equal(process.env.LP_ENV_EXPLICIT, "from-custom-file");
  } finally {
    clearProbeKeys("LP_ENV_EXPLICIT");
    rmSync(root, { recursive: true, force: true });
  }
});

test("a caller supplied environment record is populated as documented", () => {
  const root = createTree({
    ".env": "LP_ENV_MIRRORED=from-file\nLP_ENV_FROM_CALLER=from-file\n",
  });
  // The caller's record wins over the file for the key it already defines.
  const env = { LP_ENV_FROM_CALLER: "from-caller" };

  clearProbeKeys("LP_ENV_MIRRORED", "LP_ENV_FROM_CALLER");

  try {
    const loaded = loadEnvironmentFile({ cwd: root, nodeEnv: "development", env });

    assert.equal(loaded?.path, join(root, ".env"));
    assert.deepEqual(loaded.appliedKeys, ["LP_ENV_MIRRORED"]);
    // Values the file contributed reach the record the caller passed in.
    assert.equal(env.LP_ENV_MIRRORED, "from-file");
    assert.equal(env.LP_ENV_FROM_CALLER, "from-caller");
    // Deployment-provided configuration is not replaced anywhere.
    assert.equal(process.env.LP_ENV_FROM_CALLER, "from-caller");
  } finally {
    clearProbeKeys("LP_ENV_MIRRORED", "LP_ENV_FROM_CALLER");
    rmSync(root, { recursive: true, force: true });
  }
});

test("no local file means no loading, which is the CI and production case", () => {
  const root = createTree({ "pnpm-workspace.yaml": "packages: []\n" });

  try {
    assert.equal(loadEnvironmentFile({ cwd: root, nodeEnv: "development" }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


