# Getting test tokens on Base Sepolia

These are testnet and demo assets. They have no guaranteed monetary value. Do not send mainnet USDC, mainnet ETH, or any real asset to these contracts.

Network: **Base Sepolia**. Chain id: **84532**. Public RPC: `https://sepolia.base.org`. Explorer: [sepolia.basescan.org](https://sepolia.basescan.org).

## 1. Base Sepolia ETH, for gas

ERC-20 tokens cannot pay transaction fees. You need a small amount of Base Sepolia ETH in the same wallet.

1. Open the [Coinbase Developer Platform faucet](https://portal.cdp.coinbase.com/onchain-tools/faucet).
2. Sign in, choose **Base Sepolia**, choose **ETH**, paste your wallet address, and claim.
3. The published limit is small per claim (0.0001 ETH) with a higher daily cap. Repeat if the wallet still cannot pay for a transaction.
4. More faucets are listed by Base in [Get funds](https://docs.base.org/get-started/get-funds).

A wallet with zero ETH cannot create a mandate even if it holds tokens.

## 2. V1 tokens: official test USDC and WETH

The single-position form uses the registered pool's tokens. On this deployment that pair is Circle test USDC and WETH.

| Token | Kind | Address | Decimals |
| --- | --- | --- | --- |
| USDC | Official Circle test USDC. Not RXUSD. Not mainnet USDC. | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | 6 |
| WETH | Canonical Base WETH | `0x4200000000000000000000000000000000000006` | 18 |

USDC: open the [Circle faucet](https://faucet.circle.com), choose USDC and **Base Sepolia**, and paste your address. Circle documents a limit of 20 test USDC per address per network every two hours. RebalanceX cannot mint this token.

WETH: wrap Base Sepolia ETH. In a block explorer, open the WETH contract and call `deposit` with the amount of ETH you want to wrap. Leave enough ETH for later gas. Example for the scenarios below: 0.05 WETH is enough for one pass of scenarios 1–4, so wrap 0.05 and keep the rest as ETH.

## 3. V2 tokens: RXUSD and RXETH

These are RebalanceX demo tokens. They are not USDC and not WETH.

| Token | Name | Address | Decimals |
| --- | --- | --- | --- |
| RXUSD | RX Test Dollar | `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58` | 18 |
| RXETH | RX Test Ether | `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A` | 18 |

Anyone can mint them on Base Sepolia. The site's **Get test tokens** section has a button that asks your own wallet to mint 100 of the token to itself. You can also call `mint(yourAddress, amount)` on the token contract from a block explorer. There is no private mint key in the website.

A portfolio keeper also needs at least 0.01 RXUSD staked in the V2 keeper registry before a portfolio round will accept that keeper.

## 4. Add a token to your wallet

In MetaMask or another wallet: import token, paste the address, and check the decimals in the table above. If the balance still shows zero, confirm the wallet network is Base Sepolia (84532) and that you are looking at the same address that received the tokens.

## 5. Check a balance

Open the token on [BaseScan Sepolia](https://sepolia.basescan.org) and read `balanceOf` for your address, or look at the balance hint under the deposit field in the app. The app shows a non-zero amount with enough decimals. It does not round a real balance down to zero.

## 6. If a faucet is unavailable

Use another ETH faucet from the Base documentation. For USDC, wait for Circle's rate limit or ask in Circle's Discord, as their faucet page describes. For RXUSD and RXETH, use the mint button on the site. Do not use a mainnet faucet, and do not bridge real assets.
