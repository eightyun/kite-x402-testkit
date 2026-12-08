import { checkEndpoint, validateUrl } from "./checker.js";
import { isKiteNetworkId, isPositiveUint256 } from "./kite.js";
import { readJson } from "./read-json.js";
import type { CheckReport } from "./report.js";
import { isRecord } from "./scenarios.js";

const routePath = /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*\/?)?$/;

export async function loadDeployment(path: string, origin: string) {
  const base = validateUrl(origin);
  if (base.href !== `${base.origin}/`) throw new Error("invalid_origin");

  const config = await readJson(path, 32 * 1024);
  if (
    !isRecord(config) ||
    Object.keys(config).some(
      (key) => !["schemaVersion", "network", "routes"].includes(key),
    ) ||
    config.schemaVersion !== 1 ||
    typeof config.network !== "string" ||
    !isKiteNetworkId(config.network) ||
    !Array.isArray(config.routes) ||
    config.routes.length === 0 ||
    config.routes.length > 20
  )
    throw new Error("invalid_deployment");

  const paths = new Set<string>();
  const routes = (config.routes as unknown[]).map((route) => {
    if (
      !isRecord(route) ||
      Object.keys(route).some(
        (key) => !["path", "payTo", "amount"].includes(key),
      ) ||
      typeof route.path !== "string" ||
      route.path.length > 256 ||
      !routePath.test(route.path) ||
      paths.has(route.path) ||
      typeof route.payTo !== "string" ||
      !/^0x[a-fA-F0-9]{40}$/.test(route.payTo) ||
      !isPositiveUint256(route.amount)
    )
      throw new Error("invalid_route");

    const url = new URL(route.path, base);
    if (url.pathname !== route.path) throw new Error("invalid_route");
    paths.add(route.path);
    return {
      path: route.path,
      url: url.href,
      payTo: route.payTo,
      amount: route.amount,
    };
  });
  return { origin: base.origin, network: config.network, routes };
}

export async function checkDeployment(
  deployment: Awaited<ReturnType<typeof loadDeployment>>,
) {
  const { origin, network, routes } = deployment;
  const results: Array<{
    path: string;
    expected: { payTo: string; amount: string };
    report: CheckReport;
  }> = [];

  for (const { path, url, payTo, amount } of routes) {
    const report = await checkEndpoint({ url, network, payTo, amount });
    results.push({ path, expected: { payTo, amount }, report });
  }

  const passed = results.filter(
    ({ report }) => report.status === "passed",
  ).length;
  return {
    schemaVersion: 1,
    evidence: "deployment_challenges",
    status: passed === results.length ? "passed" : "failed",
    origin,
    network,
    summary: { passed, failed: results.length - passed },
    routes: results,
  };
}
