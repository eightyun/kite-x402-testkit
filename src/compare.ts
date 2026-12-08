import { constants } from "node:fs";
import { open } from "node:fs/promises";
import {
  expectedCalls,
  isExpectedStatus,
  isMode,
  isRecord,
  type Operation,
} from "./scenarios.js";
import type { ScenarioResult } from "./simulation.js";

const operations = new Set<unknown>(["verify", "upstream", "settle"]);
const reportLimit = 64 * 1024;

function sameSequence<T>(left: readonly T[], right: readonly T[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function isCallSequence(value: unknown): value is Operation[] {
  return Array.isArray(value) && value.every((call) => operations.has(call));
}

function isHttpStatus(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 100 &&
    value <= 599
  );
}

function isScenario(value: unknown): value is ScenarioResult {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(value.id) ||
    !isMode(value.mode) ||
    !isExpectedStatus(value.mode, value.expectedHttpStatus) ||
    !isCallSequence(value.expectedCalls) ||
    !sameSequence(value.expectedCalls, expectedCalls[value.mode]) ||
    !isCallSequence(value.calls) ||
    (value.httpStatus !== undefined && !isHttpStatus(value.httpStatus)) ||
    typeof value.reasonCode !== "string" ||
    !/^[a-z][a-z0-9_]{0,63}$/.test(value.reasonCode)
  )
    return false;

  if (value.status === "failed") return value.reasonCode !== "passed";
  return (
    value.status === "passed" &&
    value.reasonCode === "passed" &&
    value.httpStatus !== undefined &&
    [value.expectedHttpStatus].flat().includes(value.httpStatus) &&
    sameSequence(value.calls, value.expectedCalls)
  );
}

export async function loadSimulationReport(
  path: string,
): Promise<Map<string, ScenarioResult>> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > reportLimit)
      throw new Error("invalid_report");
    const buffer = Buffer.alloc(reportLimit + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(
        buffer,
        length,
        buffer.length - length,
        length,
      );
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > reportLimit) throw new Error("invalid_report");
    const value: unknown = JSON.parse(buffer.toString("utf8", 0, length));
    if (
      !isRecord(value) ||
      value.schemaVersion !== 1 ||
      value.evidence !== "simulation" ||
      !Array.isArray(value.scenarios) ||
      value.scenarios.length === 0 ||
      value.scenarios.length > 20
    )
      throw new Error("invalid_report");

    const scenarios = new Map<string, ScenarioResult>();
    for (const scenario of value.scenarios as unknown[]) {
      if (!isScenario(scenario) || scenarios.has(scenario.id))
        throw new Error("invalid_report");
      scenarios.set(scenario.id, scenario);
    }
    const passed = [...scenarios.values()].every(
      (scenario) => scenario.status === "passed",
    );
    if (value.status !== (passed ? "passed" : "failed"))
      throw new Error("invalid_report");
    return scenarios;
  } finally {
    await file.close();
  }
}

interface Difference {
  id: string;
  reasonCode: "scenario_failed" | "http_status_changed";
  baselineHttpStatus: number | null;
  candidateHttpStatus: number | null;
  candidateReasonCode: string;
  baselineCalls: readonly Operation[];
  candidateCalls: readonly Operation[];
}

export function compareReports(
  baseline: Map<string, ScenarioResult>,
  candidate: Map<string, ScenarioResult>,
) {
  if ([...baseline.values()].some((scenario) => scenario.status !== "passed"))
    throw new Error("baseline_failed");
  if (baseline.size !== candidate.size) throw new Error("suite_mismatch");
  const differences: Difference[] = [];
  const statuses = (value: ScenarioResult["expectedHttpStatus"]) =>
    [value].flat().sort((first, second) => first - second);

  for (const id of [...baseline.keys()].sort()) {
    const before = baseline.get(id);
    const after = candidate.get(id);
    if (
      !before ||
      !after ||
      before.mode !== after.mode ||
      !sameSequence(
        statuses(before.expectedHttpStatus),
        statuses(after.expectedHttpStatus),
      )
    )
      throw new Error("suite_mismatch");

    if (after.status === "failed" || before.httpStatus !== after.httpStatus) {
      differences.push({
        id,
        reasonCode:
          after.status === "failed" ? "scenario_failed" : "http_status_changed",
        baselineHttpStatus: before.httpStatus ?? null,
        candidateHttpStatus: after.httpStatus ?? null,
        candidateReasonCode: after.reasonCode,
        baselineCalls: before.calls,
        candidateCalls: after.calls,
      });
    }
  }
  return {
    schemaVersion: 1,
    evidence: "simulation_comparison",
    status: differences.length === 0 ? "passed" : "failed",
    scenariosCompared: baseline.size,
    differences,
  };
}
