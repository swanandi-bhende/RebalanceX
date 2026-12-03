# Code provenance

What was written for RebalanceX, what is vendored, and which license applies. Everything below was
checked against the working tree.

## 1. Written for this project

| Area | Files |
| --- | --- |
| Contracts | `backend/contracts/src/*.sol`, `interfaces/`, `libraries/`, `portfolio/` |
| Deployment and run scripts | `backend/contracts/script/*.sol` |
| Contract tests | `backend/contracts/test/**` |
| Indexer, API and shared code | `backend/indexer/src/`, `backend/api/src/`, `backend/shared/src/` |
| Keeper agents and SDK | `backend/keepers/src/**` |
| Frontend | `frontend/app/`, `components/`, `hooks/`, `lib/` |
| Tooling | `run.mjs`, `scripts/*.mjs`, root `package.json` workspaces |

The frontend's visual tokens were reimplemented in `frontend/app/globals.css` from
`frontend/design/template.html`, a third-party UI reference kept unchanged. No component code was
copied from it.

## 2. Vendored dependencies (not committed)

`backend/contracts/lib/` is gitignored and fetched by `npm run contracts:setup` at pinned revisions:

| Package | Revision | License |
| --- | --- | --- |
| `Uniswap/v4-core` | `59d3ecf5` (1.0.2) | MIT (the historical BUSL file is retained upstream; only the MIT terms apply to the pinned sources) |
| `Uniswap/v4-periphery` | `c6e4754d` (1.0.4) | MIT |
| `Uniswap/permit2` | `cc56ad0f` | MIT |
| `foundry-rs/forge-std` | `f3dae6e6` | MIT and Apache-2.0 |
| `transmissions11/solmate` (transitive) | pinned by v4-core | **AGPL-3.0** |
| `OpenZeppelin/openzeppelin-contracts` (transitive) | pinned by v4-core | MIT |

Solmate is reached only through the local deploy script, which imports `MockERC20` for the demo
currencies. No RebalanceX contract inherits from it, but the deployed demo-token bytecode is
solmate-derived, so those tokens carry AGPL-3.0 obligations if redistributed. They are local demo
assets; a public deployment uses neutral test tokens instead.

`backend/contracts/script/permit2-runtime.hex` holds Permit2's canonical runtime bytecode, installed
at the canonical address on the local chain only, because upstream Permit2 targets solc 0.8.17. A
public deployment uses the Permit2 already deployed there.

## 3. Generated files

| File | Produced by | Committed |
| --- | --- | --- |
| `backend/contracts/out/**`, `cache/**` | `forge build` | no |
| `backend/contracts/broadcast/**` | `forge script --broadcast` | no |
| `backend/contracts/deployments/local.json` | local deployment | no |
| `backend/contracts/deployments/base-sepolia*.json` | public deployment | yes |
| `.env` | local script or the operator | no; `.env.example` is committed |
| `.data/**`, `frontend/.next/**` | runtime and build | no |

## 4. Application dependencies

Next.js, React, wagmi, viem, TanStack Query and Tailwind CSS are MIT. TypeScript is Apache-2.0 and
`tsx` is MIT. Node 22.9 or newer is required.

## 5. AI assistance

The repository was developed with AI pair-programming assistance under human direction: contract
design decisions, review, testing strategy and release verification were performed by the author. No
third-party code was copied into RebalanceX sources; upstream packages are consumed as pinned
dependencies. Uniswap patterns (hook permission mining, `getHookPermissions`, the PoolManager guard)
follow the public v4 documentation and template. External sources used for verification (deployment
addresses, documentation, Blockscout) are cited in the document that relies on them.

## 6. License

MIT — see [../LICENSE](../LICENSE) (Copyright (c) 2026 Swanandi Bhende). Vendored dependencies keep
their own licenses above.
