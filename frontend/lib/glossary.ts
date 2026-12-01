/**
 * Short definitions used by the in-app glossary. Wording is for someone who uses a wallet and has
 * not worked with Uniswap v4 concentrated liquidity. Keep each body to one or two sentences.
 */
export const GLOSSARY = {
  lp: {
    label: "Liquidity provider (LP)",
    body: "The wallet that owns the vault, deposits the tokens, and writes the mandate. Only this wallet can pause, exit, or withdraw.",
  },
  keeper: {
    label: "Keeper",
    body: "A separate wallet that stakes, proposes a new range, and may execute if it wins. A keeper never holds the LP's position or tokens.",
  },
  mandate: {
    label: "Mandate",
    body: "The onchain rulebook: allowed range width, centre, drift, reward cap, cooldown, and scoring weights. Proposals outside it are rejected.",
  },
  vault: {
    label: "Vault",
    body: "The contract that holds the position. It owns the Uniswap v4 position NFT. The LP owns the vault.",
  },
  portfolio: {
    label: "Portfolio",
    body: "One vault that holds up to four positions in the same token pair. One plan updates every position in a single transaction.",
  },
  position: {
    label: "Position",
    body: "Concentrated liquidity placed between two ticks in one pool. Fees accrue only while the pool price is inside that range.",
  },
  concentrated: {
    label: "Concentrated liquidity",
    body: "Liquidity that is active only between two prices. It earns fees inside that band and sits idle when the price leaves it.",
  },
  range: {
    label: "Liquidity range",
    body: "The lower and upper ticks of a position. A rebalance moves this band. It does not change who owns the position.",
  },
  tick: {
    label: "Tick and tick spacing",
    body: "A tick is a price step in the pool. Ranges must start and end on multiples of the pool's tick spacing, or the pool rejects them.",
  },
  pool: {
    label: "Pool",
    body: "One Uniswap v4 market: a token pair, a fee, a tick spacing, and this deployment's hook. Only pools the protocol has registered can be used.",
  },
  pair: {
    label: "Token pair",
    body: "The two tokens in a pool. A portfolio may use several fee tiers, but every position must use the same two tokens. There is no cross-pair swap.",
  },
  rebalance: {
    label: "Rebalance",
    body: "Moving a position from its current range to a new one that still fits the mandate. It is not a promise of fees collected.",
  },
  round: {
    label: "Round",
    body: "One competition. Keepers submit proposals until the window closes, one proposal is selected, and that keeper may execute before the deadline.",
  },
  proposal: {
    label: "Proposal",
    body: "A keeper's offered range, or a full portfolio plan, plus the reward they ask for. The coordinator checks it against the mandate before scoring it.",
  },
  scoring: {
    label: "Scoring",
    body: "A published integer formula. Lower is better. Ties break on a smaller reward, then earlier submission, then keeper address.",
  },
  stake: {
    label: "Stake",
    body: "Tokens a keeper locks in the keeper registry to become eligible. The stake is not the LP's liquidity, and the two registries do not share a balance.",
  },
  coordinator: {
    label: "Coordinator",
    body: "The contract that opens rounds, stores proposals, picks the winner, and allows only that keeper to execute.",
  },
  hook: {
    label: "Hook",
    body: "Uniswap v4 code that runs when liquidity is added or removed. It allows the change only for the vault's open execution.",
  },
  nft: {
    label: "Position NFT",
    body: "The Uniswap v4 receipt for a position. The vault holds it. A keeper cannot transfer it.",
  },
  escrow: {
    label: "Escrow",
    body: "Reward tokens the LP deposits for the winning keeper. If the balance is below the reward cap, a round cannot pay out.",
  },
  weight: {
    label: "Allocation weight",
    body: "Each portfolio position's target share, in basis points that sum to 10,000. This is a share of the portfolio, not a dollar value.",
  },
  budget: {
    label: "Risk budget",
    body: "The most of each token a position, a pool, or the whole portfolio may use. Amounts are token units. There is no USD oracle.",
  },
  cooldown: {
    label: "Cooldown",
    body: "The minimum time after a successful execution before another round can complete. The coordinator enforces it.",
  },
  drift: {
    label: "Drift",
    body: "How far the pool tick may move between the round's reference tick and execution. A larger move makes the proposal stale.",
  },
  rewardCap: {
    label: "Reward cap",
    body: "The most a keeper may ask to be paid for one execution. A higher request scores worse, and a request above the cap is rejected.",
  },
} as const;

export type GlossaryId = keyof typeof GLOSSARY;

export const GLOSSARY_IDS = Object.keys(GLOSSARY) as GlossaryId[];
