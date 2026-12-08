import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { KITE_NETWORKS } from "../src/kite.js";
import { loadPaymentRecords, reconcileRecords } from "../src/reconcile.js";

const payer = "0x1111111111111111111111111111111111111111";
const payTo = "0x2222222222222222222222222222222222222222";
const goodHash = `0x${"ab".repeat(32)}`;
const mismatchHash = `0x${"cd".repeat(32)}`;
const pendingHash = `0x${"ef".repeat(32)}`;
const blockHash = `0x${"12".repeat(32)}`;
const amount = "1000000000000000";
const transferTopic =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

function transfer(transactionHash: string, value = amount) {
  return {
    address: KITE_NETWORKS["eip155:2368"].asset,
    topics: [
      transferTopic,
      `0x${payer.slice(2).padStart(64, "0")}`,
      `0x${payTo.slice(2).padStart(64, "0")}`,
    ],
    data: `0x${BigInt(value).toString(16).padStart(64, "0")}`,
    transactionHash,
    blockHash,
    blockNumber: "0x20",
    logIndex: "0x0",
    removed: false,
  };
}

async function rpcFixture(t: TestContext) {
  const transactions: Record<string, unknown> = {
    [goodHash]: {
      transactionHash: goodHash,
      blockHash,
      blockNumber: "0x20",
      status: "0x1",
      logs: [transfer(goodHash)],
    },
    [mismatchHash]: {
      transactionHash: mismatchHash,
      blockHash,
      blockNumber: "0x20",
      status: "0x1",
      logs: [transfer(mismatchHash, "1")],
    },
    [pendingHash]: null,
  };
  const server: Server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    const { id, method, params } = JSON.parse(body) as {
      id: number;
      method: string;
      params: unknown[];
    };
    const result =
      method === "eth_chainId"
        ? "0x940"
        : method === "eth_getTransactionReceipt"
          ? transactions[params[0] as string]
          : method === "eth_blockNumber"
            ? "0x30"
            : method === "eth_getBlockByNumber"
              ? { number: "0x20", hash: blockHash }
              : undefined;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  );
  return `http://127.0.0.1:${address.port}/rpc`;
}

test("reconcile classifies request records against Kite settlement receipts", async (t) => {
  const rpcUrl = await rpcFixture(t);
  const records = [
    { requestId: "paid-1", transactionHash: goodHash, payer, payTo, amount },
    { requestId: "unknown-1", transactionHash: null, payer, payTo, amount },
    {
      requestId: "mismatch-1",
      transactionHash: mismatchHash,
      payer,
      payTo,
      amount,
    },
    {
      requestId: "pending-1",
      transactionHash: pendingHash,
      payer,
      payTo,
      amount,
    },
  ];
  await assert.rejects(
    reconcileRecords(records, { rpcUrl, timeoutMs: 99 }),
    /invalid_options/,
  );
  const report = await reconcileRecords(records, { rpcUrl, timeoutMs: 3000 });
  assert.equal(report.status, "failed");
  assert.deepEqual(report.summary, {
    total: 4,
    verified: 1,
    missingReference: 1,
    failed: 1,
    inconclusive: 1,
  });
  assert.deepEqual(
    report.requests.map((row) => [row.requestId, row.status, row.reasonCode]),
    [
      ["paid-1", "verified", "passed"],
      ["unknown-1", "missing_reference", "missing_transaction_hash"],
      ["mismatch-1", "failed", "transfer_mismatch"],
      ["pending-1", "inconclusive", "receipt_not_found"],
    ],
  );
});

test("reconcile input is bounded and rejects duplicate request or transaction identities", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "kite-reconcile-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "records.json");
  const row = {
    requestId: "same",
    transactionHash: goodHash,
    payer,
    payTo,
    amount,
  };
  const save = (requests: unknown[]) =>
    writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        network: "eip155:2368",
        requests,
      }),
    );

  await save([row, row]);
  await assert.rejects(loadPaymentRecords(path), /invalid_record/);
  await save([row, { ...row, requestId: "other" }]);
  await assert.rejects(loadPaymentRecords(path), /duplicate_transaction/);
  await save(
    Array.from({ length: 21 }, (_, index) => ({
      ...row,
      requestId: `id-${index}`,
      transactionHash: null,
    })),
  );
  await assert.rejects(loadPaymentRecords(path), /invalid_records/);
});
