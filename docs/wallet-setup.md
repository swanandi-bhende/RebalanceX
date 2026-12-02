# Connect a wallet to Base Sepolia

RebalanceX on this demo talks only to Base Sepolia. Chain id **84532** (`0x14a34`). It does not use Ethereum Mainnet (chain 1), Base Mainnet (chain 8453), or Ethereum Sepolia (chain 11155111).

Base Sepolia is a test network. It uses test ETH for transaction fees. RXUSD, RXETH, and the other demo assets have no guaranteed monetary value. A transaction here is not a mainnet transfer. A wallet screen that says "Ethereum" is not Base Sepolia, even though both networks use a coin named ETH.

Official network details: [Connect to Base](https://docs.base.org/get-started/connect-to-base).

| Setting | Value |
| --- | --- |
| Network name | Base Sepolia |
| RPC URL | `https://sepolia.base.org` |
| Chain ID | 84532 |
| Chain ID (hex) | `0x14a34` |
| Currency symbol | ETH |
| Block explorer | `https://sepolia.basescan.org` |

Base's current documentation publishes `sepolia.basescan.org` as the Base Sepolia explorer. The app uses that explorer.

## Why this network

The deployed mandate, portfolio, and demo-token contracts are on Base Sepolia. A mint or deposit sent on another network does not reach those contracts. MetaMask will still open a confirmation, often shown as sending 0 ETH with no token change, because the address is not the demo token on that other network.

## Automatic setup

On any page, open **Connect your wallet to Base Sepolia** and click **Add or switch to Base Sepolia**.

The site then:

1. Reads `eth_chainId` from the wallet. It does not trust the network name printed in the header.
2. If the wallet is already on 84532, it stops.
3. Otherwise it calls `wallet_switchEthereumChain` with `0x14a34`.
4. If the wallet answers that it does not know the chain (error 4902), the site calls `wallet_addEthereumChain` with the table above, then switches again.
5. It reads `eth_chainId` once more. Adding the network is not treated as a successful switch.

If you close the wallet prompt, nothing is added and nothing is minted.

## MetaMask, manually

MetaMask's current help page is [How to add a network](https://support.metamask.com/configure/networks/how-to-add-a-custom-network-rpc/). Labels change between versions.

Current extension:

1. Open MetaMask and unlock it.
2. On the Tokens tab, open the All networks menu.
3. Choose Manage networks.
4. Choose Add a custom network.
5. Enter the table above and save.
6. Open the network menu again and select Base Sepolia.

Older extensions use the network selector, then Add network, then Add a network manually. The fields are the same.

## Coinbase Wallet

Coinbase's help for custom networks: [Layer 2 networks and sidechains](https://help.coinbase.com/en/wallet/layer2-networks/layer2-networks-and-sidechains).

1. Open Settings, then Networks.
2. If Base Sepolia is already listed, select it.
3. Otherwise press the plus button, enter the table above, and save.

You can also use the site's Add or switch button. Menu names vary by app version.

## Rabby

Ledger's current Rabby article, [How to add a custom network to Rabby Wallet](https://support.ledger.com/article/How-to-add-a-custom-network-to-Rabby-Wallet), describes the extension path:

1. Open the network arrow at the top of Rabby.
2. Choose Custom Network, then Add Custom Network.
3. Enter the table above and confirm.

The site button uses the same standard wallet methods, so you do not have to type the values when that button is available.

## Check the active network

After switching, the site status should say **Connected to Base Sepolia** and the header should say **Base Sepolia · 84532**. If the header says **Wrong network** and a different chain number, the wallet did not switch. Do not continue.

In the wallet, the selected network name should be Base Sepolia, and a transaction preview should not say Ethereum.

## If the wallet says the network is unsupported

Use the Add or switch button again, or add the network manually with the table. Do not substitute Base Mainnet or Ethereum Sepolia. If the prompt was closed, nothing changed; open it again.

## Test ETH, RXUSD, and RXETH

Gas and token steps are in [getting-test-tokens.md](getting-test-tokens.md).

- Base Sepolia ETH comes from a faucet, including the [Coinbase Developer Platform faucet](https://portal.cdp.coinbase.com/onchain-tools/faucet). ETH on Ethereum Mainnet cannot pay Base Sepolia fees.
- RXUSD `0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58` and RXETH `0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A` are RebalanceX demo tokens, 18 decimals, deployed on Base Sepolia. They are not networks, not USDC, and not WETH. On Base Sepolia their `mint(address,uint256)` function is public. The site's mint buttons send that call for 100 tokens to the connected address, and only after the wallet is on chain 84532.
- Adding a token to the wallet uses `wallet_watchAsset` or a manual import. That only changes what the wallet displays. It does not mint, transfer, or spend tokens. Token steps are in [getting-test-tokens.md](getting-test-tokens.md).
- To display a token, import the contract address and the decimals above while the wallet is on Base Sepolia.
