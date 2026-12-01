/**
 * Idempotent Base Sepolia top-up of RXUSD and RXETH for the four demo wallets.
 * Public mint on the project demo tokens only. Does not send ETH or official USDC.
 * Never prints a private key.
 */
import {readFileSync} from "node:fs";
import {createPublicClient, createWalletClient, formatUnits, getAddress, http, parseAbi} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {baseSepolia} from "viem/chains";

const CHAIN_ID = 84532;
const TARGET = 200n * 10n ** 18n;
const RECIPIENTS = [
  "0x1ddD3B4B0CAa2fD0A436B976aac8a7DFb719E4d4",
  "0x36Dc780DA078Ab4b8C5923bEd34eF4546DCb8ce6",
  "0xd182af8155f1D4E2A05A4aA811A2056d1b961960",
  "0x28FB61Dc27a37091f53C0c37b5026AdBbF5E1F46",
].map((address) => getAddress(address));

const TOKENS = [
  {symbol: "RXUSD", address: getAddress("0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58"), decimals: 18},
  {symbol: "RXETH", address: getAddress("0xD855c77Be3bF94f8267b2182d4FD4bd0eE1cBe4A"), decimals: 18},
];

const USDC = getAddress("0x036CbD53842c5426634e7929541eC2318f3dCF7e");
const abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function mint(address,uint256)",
]);

function readKey() {
  const env = readFileSync(new URL("../.env", import.meta.url), "utf8");
  const line = env.split("\n").find((entry) => entry.startsWith("DEPLOYER_PRIVATE_KEY="));
  if (!line) throw new Error("DEPLOYER_PRIVATE_KEY is missing");
  const raw = line.slice("DEPLOYER_PRIVATE_KEY=".length).trim().replace(/^["']|["']$/g, "");
  return raw.startsWith("0x") ? raw : `0x${raw}`;
}

const client = createPublicClient({chain: baseSepolia, transport: http("https://sepolia.base.org")});

const chainId = await client.getChainId();
if (chainId !== CHAIN_ID) throw new Error(`Refusing to run: chain id ${chainId}`);

console.log(`Network: Base Sepolia chain id ${chainId}`);
console.log("Source: public mint on RXUSD and RXETH, signed by the deployer account. No ETH and no USDC transfers.");

const account = privateKeyToAccount(readKey());
console.log(`Authorized source account: ${account.address}`);

for (const token of TOKENS) {
  const [symbol, decimals] = await Promise.all([
    client.readContract({address: token.address, abi, functionName: "symbol"}),
    client.readContract({address: token.address, abi, functionName: "decimals"}),
  ]);
  console.log(`${symbol} ${token.address} decimals ${decimals}`);
  if (symbol !== token.symbol || Number(decimals) !== token.decimals) {
    throw new Error(`Token mismatch for ${token.symbol}`);
  }
}

const plan = [];
for (const recipient of RECIPIENTS) {
  const eth = await client.getBalance({address: recipient});
  const usdc = await client.readContract({address: USDC, abi, functionName: "balanceOf", args: [recipient]});
  console.log(`\n${recipient}`);
  console.log(`  ETH ${formatUnits(eth, 18)} (not topped up)`);
  console.log(`  USDC ${formatUnits(usdc, 6)} (official test token, not mintable here)`);
  for (const token of TOKENS) {
    const current = await client.readContract({
      address: token.address,
      abi,
      functionName: "balanceOf",
      args: [recipient],
    });
    const delta = current >= TARGET ? 0n : TARGET - current;
    plan.push({recipient, token, current, delta});
    console.log(
      `  ${token.symbol} current ${formatUnits(current, 18)} target ${formatUnits(TARGET, 18)} mint ${formatUnits(delta, 18)}`,
    );
  }
}

if (!process.argv.includes("--send")) {
  console.log("\nDry run only. Re-run with --send to mint the amounts above.");
  process.exit(0);
}

const wallet = createWalletClient({account, chain: baseSepolia, transport: http("https://sepolia.base.org")});
for (const item of plan) {
  if (item.delta === 0n) continue;
  const hash = await wallet.writeContract({
    address: item.token.address,
    abi,
    functionName: "mint",
    args: [item.recipient, item.delta],
  });
  const receipt = await client.waitForTransactionReceipt({hash});
  const after = await client.readContract({
    address: item.token.address,
    abi,
    functionName: "balanceOf",
    args: [item.recipient],
  });
  console.log(
    `${item.token.symbol} ${item.recipient} tx ${hash} status ${receipt.status} balance ${formatUnits(after, 18)}`,
  );
  if (receipt.status !== "success" || after < TARGET) {
    throw new Error(`Funding failed for ${item.recipient} ${item.token.symbol}`);
  }
}
console.log("Funding complete. ETH and USDC were not sent.");
