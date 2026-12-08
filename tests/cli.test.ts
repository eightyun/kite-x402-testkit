import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import type { ScenarioResult, SimulationReport } from "../src/simulation.js";
import { startFixture, stopFixture } from "./helpers.js";

const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));

async function runCli(
  args: string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, [cliPath, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

test("CLI emits JSON and returns success for a passing endpoint", async () => {
  const fixture = await startFixture();
  try {
    const result = await runCli([
      "check",
      "--url",
      fixture.url,
      "--format",
      "json",
    ]);
    assert.equal(result.code, 0, result.stderr);
    const report = JSON.parse(result.stdout) as {
      status: string;
      reasonCode: string;
    };
    assert.equal(report.status, "passed");
    assert.equal(report.reasonCode, "passed");
  } finally {
    await stopFixture(fixture.server);
  }
});

test("CLI uses separate exit codes for failed checks and invalid input", async () => {
  const invalidInput = await runCli(["check", "--url", "http://example.com"]);
  assert.equal(invalidInput.code, 2);

  const result = await runCli(["unknown"]);
  assert.equal(result.code, 2);

  const fixture = await startFixture({ status: 200 });
  try {
    const failedCheck = await runCli(["check", "--url", fixture.url]);
    assert.equal(failedCheck.code, 1);
  } finally {
    await stopFixture(fixture.server);
  }
});

const coreSuite = fileURLToPath(
  new URL("../../examples/scenarios/core.json", import.meta.url),
);

test("simulate reports gateway startup failure with a nonzero JUnit result", async () => {
  const result = await runCli([
    "simulate",
    "--suite",
    coreSuite,
    "--format",
    "junit",
    "--",
    process.execPath,
    "-e",
    "process.exit(1)",
  ]);
  assert.equal(result.code, 1, result.stderr);
  assert.equal(result.stderr, "");
  assert.match(
    result.stdout,
    /<testsuite name="kite-x402\.simulation" tests="4" failures="4"/,
  );
  assert.match(result.stdout, /<failure message="gateway_exited">/);
});

test("simulate rejects input before launching the gateway", async () => {
  const badFormat = await runCli([
    "simulate",
    "--suite",
    coreSuite,
    "--format",
    "text",
    "--",
    process.execPath,
  ]);
  assert.equal(badFormat.code, 2);
  assert.equal(badFormat.stdout, "");

  const invalidSuite = await runCli([
    "simulate",
    "--suite",
    cliPath,
    "--",
    process.execPath,
  ]);
  assert.equal(invalidSuite.code, 2);
  assert.match(invalidSuite.stderr, /invalid or unreadable scenario suite/);
});

test("compare rejects release regressions and incomparable simulation reports", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "testkit-compare-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const baseline = join(dir, "baseline.json");
  const candidate = join(dir, "candidate.json");
  const success: ScenarioResult = {
    id: "paid-success",
    mode: "success",
    status: "passed",
    reasonCode: "passed",
    expectedHttpStatus: 200,
    httpStatus: 200,
    expectedCalls: ["verify", "upstream", "settle"],
    calls: ["verify", "upstream", "settle"],
  };
  const timeout: ScenarioResult = {
    id: "upstream-timeout",
    mode: "upstream-timeout",
    status: "passed",
    reasonCode: "passed",
    expectedHttpStatus: [502, 504],
    httpStatus: 502,
    expectedCalls: ["verify", "upstream"],
    calls: ["verify", "upstream"],
  };
  const save = (path: string, scenarios: ScenarioResult[]) => {
    const report: SimulationReport = {
      schemaVersion: 1,
      evidence: "simulation",
      status: scenarios.every((scenario) => scenario.status === "passed")
        ? "passed"
        : "failed",
      scenarios,
    };
    return writeFile(path, JSON.stringify(report));
  };
  const compare = () =>
    runCli(["compare", "--baseline", baseline, "--candidate", candidate]);
  const failed: ScenarioResult = {
    ...success,
    status: "failed",
    reasonCode: "unexpected_call_sequence",
    httpStatus: 502,
    calls: ["verify", "upstream"],
  };

  await save(baseline, [success, timeout]);

  await t.test(
    "matches scenarios by ID and ignores order of allowed HTTP statuses",
    async () => {
      await save(candidate, [
        { ...timeout, expectedHttpStatus: [504, 502] },
        success,
      ]);
      const result = await compare();
      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), {
        schemaVersion: 1,
        evidence: "simulation_comparison",
        status: "passed",
        scenariosCompared: 2,
        differences: [],
      });
    },
  );

  await t.test(
    "reports failures and status changes within allowed sets",
    async () => {
      await save(candidate, [{ ...timeout, httpStatus: 504 }, failed]);
      const result = await compare();
      assert.equal(result.code, 1, result.stderr);
      const { differences } = JSON.parse(result.stdout) as {
        differences: Array<Record<string, unknown>>;
      };
      assert.deepEqual(differences, [
        {
          id: "paid-success",
          reasonCode: "scenario_failed",
          baselineHttpStatus: 200,
          candidateHttpStatus: 502,
          candidateReasonCode: "unexpected_call_sequence",
          baselineCalls: ["verify", "upstream", "settle"],
          candidateCalls: ["verify", "upstream"],
        },
        {
          id: "upstream-timeout",
          reasonCode: "http_status_changed",
          baselineHttpStatus: 502,
          candidateHttpStatus: 504,
          candidateReasonCode: "passed",
          baselineCalls: ["verify", "upstream"],
          candidateCalls: ["verify", "upstream"],
        },
      ]);
    },
  );

  await t.test("rejects missing or redefined scenarios", async () => {
    for (const scenarios of [
      [success],
      [success, { ...timeout, expectedHttpStatus: 502 }],
    ]) {
      await save(candidate, scenarios);
      const result = await compare();
      assert.equal(result.code, 2);
      assert.match(result.stderr, /different scenario definitions/);
    }
  });

  await t.test("rejects inconsistent and oversized reports", async () => {
    await save(candidate, [success, { ...timeout, httpStatus: 503 }]);
    const inconsistent = await compare();
    assert.equal(inconsistent.code, 2);
    assert.match(
      inconsistent.stderr,
      /Invalid or unreadable simulation report/,
    );

    await writeFile(candidate, Buffer.alloc(64 * 1024 + 1));
    assert.equal((await compare()).code, 2);
  });

  await t.test("requires a passing baseline", async () => {
    await save(baseline, [failed, timeout]);
    await save(candidate, [success, timeout]);
    const result = await compare();
    assert.equal(result.code, 2);
    assert.match(result.stderr, /Every baseline scenario must have passed/);
  });
});
