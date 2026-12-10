# Changelog

## 1.1.0 · 2026-12-10

- Reconcile a bounded merchant request export against Kite testnet settlement receipts.
- Add a deployment check that verifies expected Kite x402 terms across public GET routes and reports mismatches for release automation.
- Compare a candidate gateway simulation with a passing baseline and report release regressions from local JSON files.
- Check the official Express and Gin simulations against reviewed baselines in CI and upload the JSON comparison alongside JUnit.
- Limit the external gateway CI matrix and integration examples to the official Kite Express and Gin templates.
- Document testnet evidence verification using public transaction details and Kite RPC.

## 1.0.0 · 2026-11-23

- Add `verify-receipt` to check confirmed Kite testnet pieUSD transfers through read-only RPC.
- Document a controlled testnet payment that returned the expected business response and settled `0.001 pieUSD`.
- Patch the pinned official Go + Gin template in CI so explicit verification failures stop the request and settlement controls when upstream success headers are released.
- Add `simulate` with a shared suite for successful delivery, upstream failure, verification refusal, settlement refusal, and upstream timeout.
- Export simulation results as JSON or JUnit and run the core suite against the official Kite Express and Gin templates in CI.
- Package the compiled CLI, simulation suites, and user documentation in the npm tarball.

## 0.1.0

- Add an unpaid x402 v2 challenge checker for Kite mainnet and testnet.
- Add text and JSON reports with stable reason codes and CI exit statuses.
- Add local HTTP fixture and protocol boundary tests.
