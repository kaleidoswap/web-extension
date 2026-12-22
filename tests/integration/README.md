# Integration tests

These optional suites exercise live services including Spark regtest and
Arkade. Run them locally with `pnpm test:integration`. The default unit
test command skips these suites.

## Why a separate runner

Integration tests require a network connection, test funds and live
infrastructure. The dedicated configuration (`vitest.integration.config.ts`)
keeps them separate from the unit tests.

## Opt-in gating

Each suite is gated on an env var and skipped otherwise, so a developer who
runs `pnpm test:integration` without the setup won't hit the network:

| Suite                                                | Env var                   | Required additional vars                                                               |
| ---------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------- |
| `arkade-delegation.int.test.ts`                      | `ARKADE_INTEGRATION=true` | `ARKADE_MNEMONIC` (mandatory on mainnet; defaults to a signet test mnemonic on signet) |
| Other Arkade adapter suites (`arkade-*.int.test.ts`) | `ARKADE_INTEGRATION=true` | `ARKADE_MNEMONIC` or `TEST_MNEMONIC`                                                   |
| Spark adapter suites (`spark-*.int.test.ts`)         | `SPARK_INTEGRATION=true`  | `SPARK_MNEMONIC` or `TEST_MNEMONIC`                                                    |

If the gate env var is unset or not `true`, the corresponding suite is skipped
via `describe.skipIf(...)` and leaves no failing assertions. Any optional tuning
knobs are documented at the top of each test file.

## Mainnet safety

Suites that can hit mainnet **must** refuse to run without an explicit
suite-specific mnemonic env var. The shared test mnemonic is never acceptable
on mainnet. The guard is enforced in the test itself.

- `ARKADE_MNEMONIC` must be set when `ARKADE_NETWORK=mainnet`.
- `SPARK_MNEMONIC` must be set when `SPARK_NETWORK=mainnet`.

## Shared test mnemonic

A single BIP39 mnemonic can be shared across Spark (regtest) and Arkade
(signet) integration suites so a developer only has to fund one wallet. The
mnemonic is **required** to come from the environment — there is no default
literal baked into the repo. If neither a suite-specific override nor
`TEST_MNEMONIC` is set, the suite throws and is skipped.

Resolution order for the mnemonic used by a suite:

1. Suite-specific override — `SPARK_MNEMONIC` or `ARKADE_MNEMONIC`.
2. `TEST_MNEMONIC` — shared fallback across suites.

The suite operator is responsible for funding the wallet derived from
whatever mnemonic they provide on the relevant network (Spark regtest
faucet, Arkade signet / mutinynet faucet).

Never set the shared mnemonic as the active wallet on mainnet, and never
commit a funded mainnet mnemonic to the repo or `.env` files.

## Spark unilateral exit Phase 0

The wallet-engine exit implementation is gated on local regtest evidence. The extension
pins Spark SDK 0.15.0. Run the network-isolated SDK checks with:

```sh
pnpm exec vitest run --config vitest.config.ts tests/unit/spark-unilateral-exit-sdk.test.ts
```

These tests show that the SDK asks the Spark operator for missing parents with
`query_nodes(includeParents: true)`, and rebuilds the same branch from a
complete offline cache. An incomplete offline cache can return a partial branch
without an error. The wallet-engine implementation must verify that the branch
reaches its root and matches the intended leaf before using it. The package
builder uses signed refund bytes supplied by the leaf. For an anchorless refund,
the test verifies that the local leaf key signs the fee-paying child.

For the local integration check, start the loopback Spark operators and Bitcoin
Core regtest stack with transaction lookup enabled. Stop the local Spark Service
Provider at the SDK's `LOCAL` endpoint. Use a disposable chain. The test starts
a new wallet and mines test coins for its deposit and separate fee UTXO.

```sh
SPARK_EXIT_REGTEST=true pnpm exec vitest run --config vitest.integration.config.ts tests/integration/spark-unilateral-exit.int.test.ts
```

The Bitcoin RPC uses `BITCOIN_RPC_URL`, `BITCOIN_RPC_USER`, and
`BITCOIN_RPC_PASSWORD` with the SDK's local faucet defaults. The test requires a
loopback RPC reporting `regtest` and checks that the SSP port refuses connections
before preparing the exit and after submitting the packages. It verifies the
fresh deposit's operator record, checks each package with `testmempoolaccept`,
then calls `submitpackage` and mines the transactions on the disposable chain.

The SDK unit checks run offline. The integration check requires the local
regtest and Spark operator fixture described above.
