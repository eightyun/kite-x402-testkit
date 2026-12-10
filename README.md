# Kite x402 Testkit

Kite x402 Testkit is a command-line acceptance tool for Kite x402 services. Use `check` to validate a service's unpaid x402 v2 challenge. Use `simulate` to exercise a local gateway's verification, upstream delivery, and settlement flow with controlled fixtures. Use `verify-receipt` to check a known Kite testnet transaction against expected payment terms. Use `compare` to compare a candidate simulation with a passing release baseline. Use `check-deployment` to validate the live quotes across a deployed service's routes. Use `reconcile` to match merchant request records to their Kite testnet settlement receipts. The commands report results for CI.

## Kite ecosystem integration

The checker validates the payment terms advertised by Kite x402 services: x402 v2, the `exact` scheme, Kite mainnet (`eip155:2366`) or testnet (`eip155:2368`), the network's settlement asset, and its EIP-712 domain. The chain and asset constants are defined in `src/kite.ts`; challenge decoding and validation are in `src/challenge.ts`.

The simulation exercises a Kite testnet offer using a synthetic payment payload. JSON reports label this evidence `simulation`. Receipt verification checks the chain ID, confirmations, and a matching pieUSD transfer on Kite testnet. See the [testnet walkthrough](docs/TESTNET.md) for a reproducible receipt check using only public transaction details and Kite RPC.

## Requirements

- Node.js 22 or newer
- npm 10 or newer

## Install the CLI package

Download `kite-x402-testkit-1.1.0.tgz` from the [v1.1.0 release](https://github.com/eightyun/kite-x402-testkit/releases/tag/v1.1.0) and install it with npm.

```sh
npm install --global ./kite-x402-testkit-1.1.0.tgz
kite-x402-testkit --help
```

The package includes the compiled CLI and scenario files. To run the examples below with the installed CLI, use `kite-x402-testkit` in place of `npm start --` or `node dist/src/cli.js`. For `simulate`, use an absolute path to the scenario file from the package or source checkout.

## Build from source

```sh
git clone https://github.com/eightyun/kite-x402-testkit.git
cd kite-x402-testkit
npm ci
npm run check
npm test
npm run build
```

## Run

Check a service without sending a payment:

```sh
npm start -- check --url https://api.example.com/v1/weather
```

Assert an expected Kite network and receiving wallet:

```sh
npm start -- check \
  --url https://api.example.com/v1/weather \
  --network eip155:2368 \
  --pay-to 0x1234567890123456789012345678901234567890 \
  --amount 1000000000000000 \
  --format json
```

To check a local fixture, HTTP is accepted only for loopback hosts such as `127.0.0.1` and `localhost`:

```sh
npm run example
npm start -- check --url http://127.0.0.1:8787/v1/status --network eip155:2368
```

Available options:

| Option                  | Required | Description                                                   |
| ----------------------- | -------- | ------------------------------------------------------------- |
| `--url <url>`           | Yes      | Endpoint expected to return an unpaid HTTP 402 challenge      |
| `--network <id>`        | No       | Require `eip155:2366` or `eip155:2368`                        |
| `--asset <address>`     | No       | Require a specific asset address in the matching Kite offer   |
| `--pay-to <address>`    | No       | Require a specific receiving address                          |
| `--amount <integer>`    | No       | Require an exact token amount in atomic units                 |
| `--timeout-ms <n>`      | No       | Request deadline, default `10000`, allowed range `100..30000` |
| `--format <text\|json>` | No       | Output format, default `text`                                 |

When `--network` is omitted, at least one valid Kite mainnet or testnet offer must be present. Optional asset, payee, and amount expectations are checked against the same offer. Amounts are integer token units, not human-readable USD values.

## Check deployed quotes before promotion

Keep the [expected quotes](examples/deployment.json) with your release configuration. After deploying to staging, check the routes through the same origin that clients use.

```sh
kite-x402-testkit check-deployment \
  --origin https://staging.example.com --config ./deployment.json > deployment-report.json
```

The exit code lets a release job stop promotion when a deployed route fails. The report shows the expected terms, observed offers and failure reason for each route. See the [CLI reference](docs/CLI.md#check-deployment) for the file format and limits.

## Simulate a payment flow

The external gateway matrix in CI runs the official TypeScript + Express and Go + Gin templates from `gokite-ai/kite-x402-services`. The pinned revision and build commands are in [.github/workflows/simulation.yml](.github/workflows/simulation.yml). CI applies the [Gin payment boundary patch](patches/kite-go-gin-payment-boundary.patch) to the pinned official source before compiling it. To reproduce both builds from the Testkit checkout, set `KITE_SERVICES` to the absolute path of a clean checkout of the pinned revision and run:

```sh
npm run build
(cd "$KITE_SERVICES/templates/typescript-express" && npm ci && npm run build)
git -C "$KITE_SERVICES" apply "$PWD/patches/kite-go-gin-payment-boundary.patch"
(cd "$KITE_SERVICES/templates/go-gin" && go build -mod=readonly -o kite-x402-gin .)

node dist/src/cli.js simulate --suite examples/scenarios/core.json -- \
  node "$KITE_SERVICES/templates/typescript-express/dist/index.js"

node dist/src/cli.js simulate --suite examples/scenarios/core.json --format junit -- \
  "$KITE_SERVICES/templates/go-gin/kite-x402-gin" > simulation.xml
```

The core suite checks successful delivery, an upstream HTTP error, verification refusal, and settlement refusal. Each case checks the HTTP result and exact call sequence. The fixtures use local HTTP and need no keys or funds. CI downloads the toolchains and dependencies before running the simulations.

## Compare two builds before release

Save one JSON simulation report from a known passing build and another from the candidate of the same gateway, using the same suite and route. Reuse the passing report across candidate builds.

```sh
npm start -- compare --baseline baseline.json --candidate candidate.json
```

The command identifies failed scenarios and changes in observed HTTP status. A nonzero exit lets CI block the candidate or surface an invalid comparison. See the [CLI reference](docs/CLI.md#compare) for the report and exit codes.

Testkit CI compares each official template against its checked-in passing report in [`.github/baselines`](.github/baselines). The Express and Gin jobs upload the candidate JSON, the comparison JSON when the reports can be compared, and the JUnit report. When an intentional template or suite change affects the baseline, review the old and new reports and update the corresponding baseline in the same pull request. Generate the replacement with `simulate --suite examples/scenarios/core.json --format json` and the corresponding template command above. Format the updated JSON with Prettier before committing it.

## Check exit codes and report

- `0`: all checks passed
- `1`: endpoint or challenge failed validation
- `2`: invalid CLI input or invocation

The `check` JSON output uses `schemaVersion: 1`, stable reason codes, sanitized target information, and the observed payment terms. It omits query strings, response bodies, authorization headers, cookies, and raw payment headers. The report does not contain secrets from the request because the CLI does not send any credentials.

## Reconcile merchant settlement records

Prepare a JSON export with one record per paid request. Start from the [sample records](examples/payment-records.json). Include the transaction hash from the payment response or merchant settlement log, plus the payer, receiver, and token amount.

```sh
kite-x402-testkit reconcile --records ./payment-records.json --format json
```

The report distinguishes verified settlements, missing transaction references, mismatched receipts, and RPC results that need another check. It never interprets a missing hash as proof that no payment occurred. See the [input format and limits](docs/CLI.md#reconcile).

## Recheck a settled testnet payment

See the [controlled payment example](docs/TESTNET.md) for the read-only `verify-receipt` command and expected output. The sample records a historical `0.001 pieUSD` transfer. The CLI can recheck it without a wallet or a new payment.

## Test and CI

`npm test` covers CLI behavior, Kite challenge validation, and receipt verification. Fixtures cover malformed challenges, payment term mismatches, timeouts, redirects, failed transactions, and incomplete or ambiguous receipt evidence. The suite does not contact Kite RPC, a facilitator, or any public service.

GitHub Actions runs formatting, type checking, tests, and a production build on pushes and pull requests. Gateway jobs upload JUnit reports even when a case fails. CI runs the same four core scenarios against Express and the patched Gin build. The Gin patch makes the template honor the facilitator’s explicit rejection and keeps upstream headers buffered until settlement succeeds. The pinned SDK version treats a negative verification response returned with HTTP 200 as a successful call, and the proxy can flush chunked response headers before the middleware adds the receipt or sets the final status.

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for module responsibilities, data flow, and security boundaries. See [docs/CLI.md](docs/CLI.md) for command and report details. See [CHANGELOG.md](CHANGELOG.md) for release history.

## Known limitations

- Only x402 v2 `exact` offers on the two configured Kite EVM networks are evaluated.
- A valid challenge does not prove that a paid request will succeed or settle.
- Simulations require a locally runnable gateway using the environment contract in [docs/CLI.md](docs/CLI.md).
- A separate buyer makes the paid request. `verify-receipt` checks Kite testnet pieUSD transfers and reports confirmation depth as observed through the selected RPC.

## License

Apache-2.0. See [LICENSE](LICENSE).
