/** Public Base Sepolia token facts. No secrets. */

export const BASE_SEPOLIA = {
  chainId: 84532,
  name: "Base Sepolia",
  explorer: "https://sepolia.basescan.org",
  ethFaucet: "https://portal.cdp.coinbase.com/onchain-tools/faucet",
  ethFaucetDocs: "https://docs.base.org/get-started/get-funds",
  usdcFaucet: "https://faucet.circle.com",
} as const;

export const TEST_TOKENS = {
  usdc: {
    symbol: "USDC",
    name: "Circle test USDC",
    kind: "official-testnet" as const,
    address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    decimals: 6,
    how: "Circle's public faucet. Choose USDC and Base Sepolia. This is not mainnet USDC and it is not RXUSD.",
  },
  weth: {
    symbol: "WETH",
    name: "Wrapped Ether",
    kind: "official-testnet" as const,
    address: "0x4200000000000000000000000000000000000006",
    decimals: 18,
    how: "Wrap Base Sepolia ETH: send a deposit to this contract. You need ETH left over for gas.",
  },
  rxusd: {
    symbol: "RXUSD",
    name: "RX Test Dollar",
    kind: "project-demo" as const,
    address: "0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58",
    decimals: 18,
    how: "A RebalanceX demo token. Anyone can mint it on Base Sepolia. It is not USDC and has no monetary value.",
  },
  rxeth: {
    symbol: "RXETH",
    name: "RX Test Ether",
    kind: "project-demo" as const,
    address: "0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A",
    decimals: 18,
    how: "A RebalanceX demo token. Anyone can mint it on Base Sepolia. It is not WETH and has no monetary value.",
  },
} as const;

export const V2_HOOK = "0x60dCB92eD6080Ab469b3BCc439550345026D8a00" as const;

export const V2_DEMO_POOLS = [
  {
    fee: 500,
    tickSpacing: 10,
    id: "0x838a256854cb095ae7c400a5739592e49432a0db7d17db43e575f624d4c8a0b4",
    label: "RXUSD/RXETH 0.05%",
  },
  {
    fee: 3000,
    tickSpacing: 60,
    id: "0xb0af7d109558a7dddcbd10b53c27786a32759056b05c27e448d063377fc77581",
    label: "RXUSD/RXETH 0.30%",
  },
] as const;
