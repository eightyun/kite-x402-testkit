import { isPositiveUint256 } from "./kite.js";
import { readJson } from "./read-json.js";
import { verifyReceipt, type ReceiptOptions } from "./receipt.js";
import { isRecord } from "./scenarios.js";

const ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const MAX_REQUESTS = 20;
const CONCURRENCY = 4;

export interface PaymentRecord {
  requestId: string;
  transactionHash: string | null;
  payer: string;
  payTo: string;
  amount: string;
}

export interface ReconcileOptions {
  recordsPath: string;
  rpcUrl?: string;
  confirmations?: number;
  timeoutMs?: number;
}

export async function loadPaymentRecords(
  path: string,
): Promise<PaymentRecord[]> {
  const value = await readJson(path, 64 * 1024);
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (key) => !["schemaVersion", "network", "requests"].includes(key),
    ) ||
    value.schemaVersion !== 1 ||
    value.network !== "eip155:2368" ||
    !Array.isArray(value.requests) ||
    value.requests.length === 0 ||
    value.requests.length > MAX_REQUESTS
  )
    throw new Error("invalid_records");

  const requestIds = new Set<string>();
  const transactionHashes = new Set<string>();
  const records = value.requests.map((row): PaymentRecord => {
    if (
      !isRecord(row) ||
      Object.keys(row).some(
        (key) =>
          ![
            "requestId",
            "transactionHash",
            "payer",
            "payTo",
            "amount",
          ].includes(key),
      ) ||
      typeof row.requestId !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(row.requestId) ||
      requestIds.has(row.requestId) ||
      (row.transactionHash !== null &&
        (typeof row.transactionHash !== "string" ||
          !HASH.test(row.transactionHash))) ||
      typeof row.payer !== "string" ||
      !ADDRESS.test(row.payer) ||
      typeof row.payTo !== "string" ||
      !ADDRESS.test(row.payTo) ||
      !isPositiveUint256(row.amount)
    )
      throw new Error("invalid_record");

    const transactionHash = row.transactionHash as string | null;
    if (transactionHash !== null) {
      const normalizedHash = transactionHash.toLowerCase();
      if (transactionHashes.has(normalizedHash))
        throw new Error("duplicate_transaction");
      transactionHashes.add(normalizedHash);
    }
    requestIds.add(row.requestId);
    return {
      requestId: row.requestId,
      transactionHash,
      payer: row.payer,
      payTo: row.payTo,
      amount: row.amount,
    };
  });
  return records;
}

export async function reconcileRecords(
  records: PaymentRecord[],
  options: Omit<ReconcileOptions, "recordsPath">,
) {
  if (
    (options.confirmations !== undefined &&
      (!Number.isSafeInteger(options.confirmations) ||
        options.confirmations < 1)) ||
    (options.timeoutMs !== undefined &&
      (!Number.isInteger(options.timeoutMs) ||
        options.timeoutMs < 100 ||
        options.timeoutMs > 30_000))
  )
    throw new Error("invalid_options");

  const rows: Array<Record<string, unknown>> = new Array(records.length);
  const verify = async (record: PaymentRecord) => {
    const { transactionHash, ...expected } = record;
    const receipt = await verifyReceipt({
      ...expected,
      transactionHash: transactionHash!,
      ...(options.rpcUrl === undefined ? {} : { rpcUrl: options.rpcUrl }),
      ...(options.confirmations === undefined
        ? {}
        : { confirmations: options.confirmations }),
      ...(options.timeoutMs === undefined
        ? {}
        : { timeoutMs: options.timeoutMs }),
    } satisfies ReceiptOptions);
    return {
      requestId: record.requestId,
      status: receipt.status === "passed" ? "verified" : receipt.status,
      reasonCode: receipt.reasonCode,
      transactionHash,
      expected: {
        payer: record.payer,
        payTo: record.payTo,
        amount: record.amount,
      },
      ...(receipt.block === undefined ? {} : { block: receipt.block }),
      ...(receipt.transfer === undefined ? {} : { transfer: receipt.transfer }),
    };
  };

  for (let start = 0; start < records.length; start += CONCURRENCY) {
    const chunk = records.slice(start, start + CONCURRENCY);
    const results = await Promise.all(
      chunk.map(async (record) =>
        record.transactionHash === null
          ? {
              requestId: record.requestId,
              status: "missing_reference",
              reasonCode: "missing_transaction_hash",
              transactionHash: null,
              expected: {
                payer: record.payer,
                payTo: record.payTo,
                amount: record.amount,
              },
            }
          : verify(record),
      ),
    );
    results.forEach((row, index) => {
      rows[start + index] = row;
    });
  }

  const summary = {
    total: rows.length,
    verified: rows.filter((row) => row.status === "verified").length,
    missingReference: rows.filter((row) => row.status === "missing_reference")
      .length,
    failed: rows.filter((row) => row.status === "failed").length,
    inconclusive: rows.filter((row) => row.status === "inconclusive").length,
  };
  const status =
    summary.missingReference > 0 || summary.failed > 0
      ? "failed"
      : summary.inconclusive > 0
        ? "inconclusive"
        : "passed";
  return {
    schemaVersion: 1,
    evidence: "merchant_settlement_reconciliation",
    status,
    network: "eip155:2368",
    summary,
    requests: rows,
  };
}
