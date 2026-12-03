import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {decodeFunctionData, numberToHex, pad, parseEther} from "viem";

import {
  BASE_SEPOLIA_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID_HEX,
  BASE_SEPOLIA_WALLET_CHAIN,
  DEMO_MINT_AMOUNT,
  MINT_SELECTOR,
  buildMintTransaction,
  classifyMintReceipt,
  demoBalanceCoversPortfolio,
  ensureBaseSepolia,
  explainMintFailure,
  mintRpcTransaction,
  isBaseSepoliaChain,
  mintAbi,
  mintBalanceIncreased,
  mintCalldata,
  watchAssetRequest,
  watchDemoToken,
  type WalletRequest,
} from "../lib/baseSepoliaNetwork";
import {TEST_TOKENS} from "../lib/testTokens";

const recipient = "0x1ddD3B4B0CAa2fD0A436B976aac8a7DFb719E4d4" as const;

test("Base Sepolia decimal and hex chain ids match", () => {
  assert.equal(BASE_SEPOLIA_CHAIN_ID, 84532);
  assert.equal(Number(BASE_SEPOLIA_CHAIN_ID_HEX), 84532);
  assert.equal(isBaseSepoliaChain("0x14a34"), true);
  assert.equal(isBaseSepoliaChain(1), false);
  assert.equal(isBaseSepoliaChain(8453), false);
  assert.equal(BASE_SEPOLIA_WALLET_CHAIN.rpcUrls[0], "https://base-sepolia-rpc.publicnode.com");
  assert.equal(BASE_SEPOLIA_WALLET_CHAIN.rpcUrls[1], "https://sepolia.base.org");
  assert.equal(BASE_SEPOLIA_WALLET_CHAIN.nativeCurrency.symbol, "ETH");
  assert.equal(BASE_SEPOLIA_WALLET_CHAIN.blockExplorerUrls[0], "https://sepolia.basescan.org");
});

test("mint calldata targets the deployed tokens, the connected wallet, and 100 whole tokens", () => {
  for (const token of [TEST_TOKENS.rxusd, TEST_TOKENS.rxeth]) {
    const planned = buildMintTransaction({chainId: 84532, token: token.address, recipient});
    assert.equal(planned.ok, true);
    if (!planned.ok) return;
    assert.equal(planned.to, token.address);
    assert.equal(planned.value, 0n);
    assert.equal(planned.chainId, 84532);
    assert.equal(planned.data.slice(0, 10), MINT_SELECTOR);
    const decoded = decodeFunctionData({abi: mintAbi, data: planned.data});
    assert.equal(decoded.functionName, "mint");
    assert.deepEqual(decoded.args, [recipient, parseEther("100")]);
    assert.equal(DEMO_MINT_AMOUNT, 100n * 10n ** 18n);
    assert.equal(token.decimals, 18);
  }
  const wrong = buildMintTransaction({chainId: 1, token: TEST_TOKENS.rxusd.address, recipient});
  assert.equal(wrong.ok, false);
});

test("a wallet already on Base Sepolia is not asked to add a network", async () => {
  const methods: string[] = [];
  const request: WalletRequest = async ({method}) => {
    methods.push(method);
    if (method === "eth_chainId") return "0x14a34";
    throw new Error(`unexpected ${method}`);
  };
  const result = await ensureBaseSepolia(request);
  assert.deepEqual(result, {ok: true, chainId: 84532});
  assert.deepEqual(methods, ["eth_chainId"]);
});

test("an unknown chain is added, then the switch is retried, then eth_chainId is read again", async () => {
  let chain = "0x1";
  let added = false;
  const methods: string[] = [];
  const request: WalletRequest = async ({method, params}) => {
    methods.push(method);
    if (method === "eth_chainId") return chain;
    if (method === "wallet_switchEthereumChain") {
      if (!added) {
        const error = new Error("Unrecognized chain") as Error & {code: number};
        error.code = 4902;
        throw error;
      }
      chain = (params as readonly {chainId: string}[])[0].chainId;
      return null;
    }
    if (method === "wallet_addEthereumChain") {
      added = true;
      const param = (params as readonly {chainId: string; rpcUrls: string[]}[])[0];
      assert.equal(param.chainId, "0x14a34");
      assert.equal(param.rpcUrls[0], "https://base-sepolia-rpc.publicnode.com");
      return null;
    }
    throw new Error(method);
  };
  const result = await ensureBaseSepolia(request);
  assert.equal(result.ok, true);
  assert.deepEqual(methods, [
    "eth_chainId",
    "wallet_switchEthereumChain",
    "eth_chainId",
    "wallet_addEthereumChain",
    "eth_chainId",
    "wallet_switchEthereumChain",
    "eth_chainId",
  ]);
});

test("a wrapped MetaMask chain error is not hidden, and a switch that actually lands on Base Sepolia continues", async () => {
  const wrapped = {code: -32603, message: "Internal JSON-RPC error.", data: {originalError: {code: 4902, message: "Unrecognized chain ID"}}};
  const explained = explainMintFailure(wrapped);
  assert.match(explained.detail, /Unrecognized chain ID/);
  assert.doesNotMatch(explained.message, /^The wallet request failed/);

  let chain = "0x1";
  const methods: string[] = [];
  const request: WalletRequest = async ({method}) => {
    methods.push(method);
    if (method === "eth_chainId") return chain;
    if (method === "wallet_switchEthereumChain") {
      if (methods.filter((item) => item === "wallet_switchEthereumChain").length === 1) throw wrapped;
      chain = "0x14a34";
      return null;
    }
    if (method === "wallet_addEthereumChain") return null;
    throw new Error(method);
  };
  const result = await ensureBaseSepolia(request);
  assert.equal(result.ok, true);
  assert.ok(methods.includes("wallet_addEthereumChain"));

  let reads = 0;
  const switchedDespiteError: WalletRequest = async ({method}) => {
    if (method === "eth_chainId") {
      reads += 1;
      return reads === 1 ? "0x1" : "0x14a34";
    }
    throw {code: -32603, message: "Internal JSON-RPC error."};
  };
  const recovered = await ensureBaseSepolia(switchedDespiteError);
  assert.deepEqual(recovered, {ok: true, chainId: 84532});
});

test("mint transactions use both deployed contracts, 100 tokens, zero value, and the connected wallet", () => {
  for (const token of [TEST_TOKENS.rxusd, TEST_TOKENS.rxeth] as const) {
    const rpc = mintRpcTransaction({from: recipient, token: token.address, gas: 34461n});
    assert.equal(rpc.ok, true);
    if (!rpc.ok) return;
    assert.equal(rpc.method, "eth_sendTransaction");
    assert.equal(rpc.chainId, 84532);
    assert.equal(rpc.params[0].from, recipient);
    assert.equal(rpc.params[0].to, token.address);
    assert.equal(rpc.params[0].value, "0x0");
    assert.equal(rpc.params[0].data.slice(0, 10), MINT_SELECTOR);
    assert.equal(rpc.params[0].gas, `0x${(34461).toString(16)}`);
  }
});

test("mint failures keep the wallet's reason and stay distinct from token import", () => {
  assert.match(explainMintFailure({code: 4001, message: "User rejected the request"}).message, /rejected the wallet request/);
  assert.match(explainMintFailure({message: "insufficient funds for gas * price + value"}).message, /Base Sepolia ETH/);
  assert.match(explainMintFailure({message: "execution reverted: unauthorized"}).message, /rejected the mint/);
  assert.match(explainMintFailure({code: -32603, message: "Internal JSON-RPC error."}).message, /network request failed/);
  assert.match(explainMintFailure({code: -32002, message: "Request already pending"}).message, /already open/);
  const plain = explainMintFailure({message: "RPC endpoint returned HTTP 429"});
  assert.match(plain.detail, /429/);
  assert.match(plain.message, /429/);
  assert.equal(demoBalanceCoversPortfolio(parseEther("999584.9"), parseEther("999500")), true);
  const page = readFileSync(new URL("../components/onboarding/GetTestTokens.tsx", import.meta.url), "utf8");
  assert.match(page, /if \(pending\.current \|\| busy\) return/);
  assert.match(page, /mintRpcTransaction/);
  assert.doesNotMatch(page, /wallet_watchAsset[\s\S]{0,80}mint/);
  assert.equal(demoBalanceCoversPortfolio(parseEther("10"), parseEther("30")), false);
  assert.equal(mintBalanceIncreased(parseEther("999500"), parseEther("999600")), true);
});

test("a rejected wallet request does not mint and a chain that never switches blocks the mint", async () => {
  const rejected: WalletRequest = async ({method}) => {
    if (method === "eth_chainId") return "0x1";
    const error = new Error("User rejected the request") as Error & {code: number};
    error.code = 4001;
    throw error;
  };
  const rejection = await ensureBaseSepolia(rejected);
  assert.equal(rejection.ok, false);
  if (!rejection.ok) assert.match(rejection.reason, /No tokens were minted/);

  const stuck: WalletRequest = async ({method}) => {
    if (method === "eth_chainId") return "0x1";
    return null;
  };
  const stillWrong = await ensureBaseSepolia(stuck);
  assert.equal(stillWrong.ok, false);
  if (!stillWrong.ok) assert.match(stillWrong.reason, /was not sent/);
  assert.equal(buildMintTransaction({chainId: 1, token: TEST_TOKENS.rxeth.address, recipient}).ok, false);
});

test("wallet_watchAsset uses the deployed token, 18 decimals, and refuses the wrong chain", async () => {
  for (const id of ["rxusd", "rxeth"] as const) {
    const request = watchAssetRequest(id);
    assert.equal(request.type, "ERC20");
    assert.equal(request.options.address, TEST_TOKENS[id].address);
    assert.equal(request.options.symbol, id === "rxusd" ? "RXUSD" : "RXETH");
    assert.equal(request.options.decimals, 18);
    assert.equal(request.options.chainId, 84532);
  }
  assert.equal(watchAssetRequest("rxusd", {symbol: "RXUSDC"}).options.symbol, "RXUSD");
  const wrong = await watchDemoToken(async () => true, "rxusd", 1);
  assert.equal(wrong.ok, false);
  if (!wrong.ok) assert.match(wrong.reason, /not a network/);

  const rejected = await watchDemoToken(async () => {
    const error = new Error("User rejected the request") as Error & {code: number};
    error.code = 4001;
    throw error;
  }, "rxeth", 84532);
  assert.equal(rejected.ok, false);

  const unsupported = await watchDemoToken(async () => {
    const error = new Error("Method not found") as Error & {code: number};
    error.code = -32601;
    throw error;
  }, "rxusd", 84532);
  assert.equal(unsupported.ok, false);
  if (!unsupported.ok) assert.equal(unsupported.unsupported, true);

  const added = await watchDemoToken(async ({method, params}) => {
    assert.equal(method, "wallet_watchAsset");
    const body = params as {type: string; options: {address: string; symbol: string; decimals: number; chainId: number}};
    assert.equal(body.type, "ERC20");
    assert.equal(body.options.address, TEST_TOKENS.rxusd.address);
    assert.equal(body.options.symbol, "RXUSD");
    assert.equal(body.options.decimals, 18);
    assert.equal(body.options.chainId, 84532);
    return true;
  }, "rxusd", 84532);
  assert.equal(added.ok, true);

  const wrongAccount = await watchDemoToken(
    async ({method}) => (method === "eth_accounts" ? ["0x0000000000000000000000000000000000000001"] : true),
    "rxeth",
    84532,
    undefined,
    "0x28FB61Dc27a37091f53C0c37b5026AdBbF5E1F46",
  );
  assert.equal(wrongAccount.ok, false);

  const declined = await watchDemoToken(async () => false, "rxeth", 84532);
  assert.equal(declined.ok, false);
});

test("importing a token is not the same as holding a balance, and a mint still needs a balance increase", () => {
  assert.equal(mintBalanceIncreased(0n, 0n), false);
  assert.equal(watchAssetRequest("rxusd").type, "ERC20");
});

test("a wrapped successful mint is confirmed from the token Transfer and balance, not receipt.to", () => {
  const recipient = "0x28FB61Dc27a37091f53C0c37b5026AdBbF5E1F46";
  const before = parseEther("999584.9");
  const after = parseEther("999684.9");
  const log = {
    address: TEST_TOKENS.rxusd.address,
    topics: [
      "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
      pad("0x0000000000000000000000000000000000000000", {size: 32}),
      pad(recipient, {size: 32}),
    ],
    data: numberToHex(parseEther("100"), {size: 32}),
  };
  const confirmed = classifyMintReceipt({
    status: "success",
    token: TEST_TOKENS.rxusd.address,
    recipient,
    amount: parseEther("100"),
    before,
    after,
    logs: [log],
  });
  assert.deepEqual(confirmed, {ok: true});
  const reverted = classifyMintReceipt({
    status: "reverted",
    token: TEST_TOKENS.rxusd.address,
    recipient,
    amount: parseEther("100"),
    before,
    after: before,
    logs: [],
  });
  assert.equal(reverted.ok, false);
  const confirmedWithoutCredit = classifyMintReceipt({
    status: "success",
    token: TEST_TOKENS.rxeth.address,
    recipient,
    amount: parseEther("100"),
    before: 0n,
    after: 0n,
    logs: [],
  });
  assert.equal(confirmedWithoutCredit.ok, false);
  const imported = watchAssetRequest("rxusd", {symbol: "RXUSD", decimals: 18});
  assert.equal(imported.options.symbol, "RXUSD");
  assert.notEqual(imported.options.symbol, "RXUSDC");
  assert.equal(imported.options.address, "0x1C29B911f64f835daeE95f0bC4b59c190f4B6F58");
});

test("a successful mint is accepted only when the receipt succeeded and the balance rose by 100", () => {
  const amount = parseEther("100");
  assert.equal(mintBalanceIncreased(0n, amount), true);
  assert.equal(mintBalanceIncreased(5n, 5n), false);
  assert.equal(mintCalldata(recipient).length, 2 + 8 + 64 + 64);
});
