# Code provenance

What in this repository was written for RebalanceX, what was vendored or generated, and under which
license. Everything below was verified against the working tree, not from memory.

## 1. RebalanceX-authored code

| Area | Files | Notes |
| --- | --- | --- |
| Protocol contracts | `backend/contracts/src/*.sol` (7 contracts + `interfaces/`, `libraries/`) | written for this project |
| Deployment scripts | `backend/contracts/script/DeployLocal.s.sol`, `MovePrice.s.sol` | local-chain deployment, seeding, price movement |
| Contract tests | `backend/contracts/test/**` (10 suites, 221 tests, incl. two invariant campaigns) | written for this project; use forge-std and the pinned v4 stack as dependencies |
| Indexer | `backend/indexer/src/index.ts` + `backend/shared/src/{apply,store,client,env,types,abis}.ts` | event decoding, derived state, health file |
| Read API | `backend/api/src/index.ts`, `config.ts` | HTTP views over the indexer snapshot |
| Keeper agents | `backend/keepers/src/**` | discovery, strategies, submission, execution |
| Frontend | `frontend/app/**`, `frontend/components/**`, `frontend/hooks/**`, `frontend/lib/**` | Next.js App Router, wagmi/viem; dev-only signer route in `app/api/local-wallet` |
| Tooling | `scripts/local-env.mjs`, `run.mjs`, root `package.json` workspaces | env generation from the deployment manifest, Foundry launcher |

The frontend's visual tokens were reimplemented in `frontend/app/globals.css` from
`frontend/design/template.html`, a third-party UI reference kept unchanged as a design source. No
component code was copied from it.

## 2. Vendored dependencies (not committed)

`backend/contracts/lib/` is gitignored and fetched by `npm run contracts:setup` at pinned revisions:

| Package | Revision | License (in the fetched tree) |
| --- | --- | --- |
| `Uniswap/v4-core` | `59d3ecf5` (v1.0.2) | `licenses/MIT_LICENSE` and `licenses/BUSL_LICENSE` |
| `Uniswap/v4-periphery` | `c6e4754d` (v1.0.4) | MIT (`LICENSE`) |
| `Uniswap/permit2` | `cc56ad0f` | MIT (`LICENSE`) |
| `foundry-rs/forge-std` | `f3dae6e6` | MIT + Apache-2.0 |
| `transmissions11/solmate` (transitive, via v4-core) | pinned by v4-core | **AGPL-3.0** (`LICENSE`) |
| `OpenZeppelin/openzeppelin-contracts` (transitive, via v4-core) | pinned by v4-core | MIT |

Solmate is reached only through `DeployLocal.s.sol`, which imports `MockERC20` for the two demo
currencies. No RebalanceX contract inherits from or links solmate, but the deployed `MockERC20`
bytecode is solmate-derived, so those demo tokens carry AGPL-3.0 obligations if redistributed. They
are local demo assets; a testnet deployment should deploy neutral test tokens instead (see
[deployment.md](deployment.md)).

`v4-core` ships both a BUSL and an MIT license because the pinned release converted its core sources
to MIT while retaining the historical file. Only the MIT terms apply to the pinned revision's
sources used here; the build does not modify vendored files.

## 3. Permit2 bytecode

`backend/contracts/script/permit2-runtime.hex` holds Permit2's canonical runtime bytecode, extracted
from the pinned `permit2` sources' deployment helper. `DeployLocal.s.sol` installs it at the
canonical address `0x000000000022D473030F116dDEE9F6B43aC78BA3` with `anvil_setCode` because upstream
Permit2 targets solc 0.8.17 and cannot be compiled by this workspace's 0.8.26 toolchain without
changing its settings. This only happens on the local chain; a public deployment uses the canonical
Permit2 already deployed on that network.

## 4. Generated artefacts

| Artefact | Producer | Committed? |
| --- | --- | --- |
| `backend/contracts/out/**`, `cache/**` | `forge build` | no (gitignored) |
| `backend/contracts/broadcast/**` | `forge script --broadcast` | no (gitignored) |
| `backend/contracts/deployments/local.json` | `DeployLocal.s.sol` | no; regenerated per local deployment |
| `.env` | `scripts/local-env.mjs` (from the manifest) | no; `.env.example` is committed |
| `.data/**` (indexer state, keeper transcript, logs) | runtime | no |
| `frontend/.next/**` | `next build` | no |

## 5. Dependencies and licenses (application tier)

| Dependency | Version | License |
| --- | --- | --- |
| `next`, `react`, `react-dom` | 16.4.6 / 19.3.1 | MIT |
| `wagmi`, `viem` | 3.7.11 / 2.58.1 | MIT |
| `@tanstack/react-query` | 5.x | MIT |
| `tailwindcss` | 4.3.5 | MIT |
| `typescript` | 5.9.3 | Apache-2.0 |
| `tsx` (dev runner) | per lockfile | MIT |

Node 22.9+ is required (`--env-file-if-exists`).

## 6. AI assistance

The repository was developed with AI pair-programming assistance (Freebuff / Codebuff) under human
direction: contract design decisions, review, testing strategy and release verification were
performed by the author. No third-party code was copied into RebalanceX sources; upstream packages
are consumed as pinned dependencies, and Uniswap patterns (hook permission mining, `getHookPermissions`,
PoolManager-only guard) follow the public v4 documentation and the Uniswap Foundation template.

## 7. License of this repository

MIT — see [../LICENSE](../LICENSE) (Copyright (c) 2026 Swanandi Bhende). The license covers
RebalanceX-authored files; vendored dependencies keep their own licenses as listed above.
