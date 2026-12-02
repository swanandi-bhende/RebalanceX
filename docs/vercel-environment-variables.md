# Vercel environment variables

Use these on the Vercel project for **Production** and **Preview**. Every value is public. Leave every other variable unset.

`NEXT_PUBLIC_API_URL` is not in this list. The free public site does not have an indexer or a separate API. Setting it to `localhost` makes the Vercel build fail.

## Copy these values

| Variable | Exact value | Required | Description |
|---|---|---|---|
| `NEXT_PUBLIC_CHAIN_ID` | `84532` | yes | Base Sepolia. |
| `NEXT_PUBLIC_CHAIN_NAME` | `Base Sepolia` | yes | Name shown when the wallet switches network. |
| `NEXT_PUBLIC_RPC_URL` | `https://sepolia.base.org` | yes | Free public Base Sepolia endpoint. No account and no API key. It is rate limited. |
| `NEXT_PUBLIC_EXPLORER_URL` | `https://sepolia.basescan.org` | yes | Transaction links. |
| `NEXT_PUBLIC_POOL_MANAGER_ADDRESS` | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` | yes | Uniswap v4 PoolManager. |
| `NEXT_PUBLIC_POSITION_MANAGER_ADDRESS` | `0x4B2C77d209D3405F41a037Ec6c77F7F5b8e2ca80` | yes | Uniswap v4 PositionManager. |
| `NEXT_PUBLIC_STATE_VIEW_ADDRESS` | `0x571291b572ed32ce6751a2Cb2486EbEe8DEfB9B4` | yes | Uniswap v4 StateView. |
| `NEXT_PUBLIC_REBALANCE_HOOK_ADDRESS` | `0xC117fb153dA570Abce61dd01C60F662FDfD90A00` | yes | Single-position hook. |
| `NEXT_PUBLIC_MANDATE_REGISTRY_ADDRESS` | `0x69d998618c7AEA1224C4bc5898519613c86EE42d` | yes | Single-position mandate registry. |
| `NEXT_PUBLIC_KEEPER_REGISTRY_ADDRESS` | `0x05bc92B1d0ed23f33b93E298152Ac75E5EEC2139` | yes | Single-position keeper registry. |
| `NEXT_PUBLIC_COORDINATOR_ADDRESS` | `0x1a784a5d71cC3f237900E8264D11B6534113E16A` | yes | Single-position coordinator. |
| `NEXT_PUBLIC_VAULT_FACTORY_ADDRESS` | `0x83c0d423c623F676770D0539acC69e49A2a64ab9` | yes | Single-position vault factory. |
| `NEXT_PUBLIC_REWARD_ESCROW_ADDRESS` | `0x8dCf0b82b61fa6A2D9CDDFb5efC8603367367427` | yes | Single-position reward escrow. |
| `NEXT_PUBLIC_REWARD_TOKEN_ADDRESS` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | yes | Circle test USDC, 6 decimals. |
| `NEXT_PUBLIC_TOKEN0_ADDRESS` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | yes | Pool token0. |
| `NEXT_PUBLIC_TOKEN1_ADDRESS` | `0x4200000000000000000000000000000000000006` | yes | Pool token1, WETH. |
| `NEXT_PUBLIC_POOL_FEE` | `3000` | yes | Single-position pool fee. |
| `NEXT_PUBLIC_POOL_TICK_SPACING` | `60` | yes | Single-position tick spacing. |
| `NEXT_PUBLIC_PORTFOLIO_REGISTRY_ADDRESS` | `0x39590C1F8fC9e9B956795D98B686f3a78B1F6689` | yes | Portfolio authorization registry. |
| `NEXT_PUBLIC_PORTFOLIO_FACTORY_ADDRESS` | `0xDBd072957b04Affe64e1Cd60D0Ffe6DE1E788df1` | yes | Portfolio factory. |
| `NEXT_PUBLIC_PORTFOLIO_MANDATE_REGISTRY_ADDRESS` | `0x402634a002405f8aCbA024fCF9bFBb33C92abDBb` | yes | Portfolio mandate registry. |
| `NEXT_PUBLIC_PORTFOLIO_COORDINATOR_ADDRESS` | `0xAB010c9Bfdc5513ecADC95f66AEc0C6070bF15F6` | yes | Portfolio coordinator. |
| `NEXT_PUBLIC_PORTFOLIO_REWARD_ESCROW_ADDRESS` | `0x9bB992099C7c5b89Ef8593326A45120Aa49C2C83` | yes | Portfolio reward escrow. |
| `NEXT_PUBLIC_PORTFOLIO_KEEPER_REGISTRY_ADDRESS` | `0xB0eeBD8004Fe3870E9C8846E4e989255399Cdfa2` | yes | Portfolio keeper registry. |
| `NEXT_PUBLIC_PORTFOLIO_REWARD_TOKEN_ADDRESS` | `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58` | yes | RXUSD, 18 decimals. |
| `NEXT_PUBLIC_KEEPER_MIN_STAKE` | `5000000000000000000` | no | Default shown on the keeper form. |

RXETH is `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A`. The site reads it from the token module. There is no environment variable for it.

Leave these unset:

- `NEXT_PUBLIC_API_URL`
- `NEXT_PUBLIC_ENABLE_LOCAL_WALLET`
- `NEXT_PUBLIC_KEEPER_ALPHA_ADDRESS`
- `NEXT_PUBLIC_KEEPER_BETA_ADDRESS`
- `NEXT_PUBLIC_KEEPER_GAMMA_ADDRESS`

Do not add `RPC_URL`, `DEPLOYER_PRIVATE_KEY`, `KEEPER_ALPHA_PRIVATE_KEY`, `KEEPER_BETA_PRIVATE_KEY`, `KEEPER_GAMMA_PRIVATE_KEY`, `ANVIL_LOCAL_WALLET_KEY`, or `DATABASE_URL`. None of them belong on Vercel, and this free deployment does not have another host that needs them.
