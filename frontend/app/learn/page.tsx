import {Card} from "@/components/ui/Card";
import {PageHeader} from "@/components/ui/PageHeader";
import {WalletNetworkGuide} from "@/components/onboarding/WalletNetworkGuide";

const terms = [
  ["Mandate", "Instructions and limits you give keepers for managing your liquidity."],
  ["Vault", "A smart contract that holds your liquidity position and tokens. Your wallet owns it."],
  ["Keeper", "An independent operator competing to manage liquidity positions."],
  ["Proposal", "A keeper's suggested new price range and the reward they ask for."],
  ["Tick", "A number Uniswap uses to represent a price level."],
  ["Tick spacing", "The allowed interval between price-range boundaries."],
  ["Escrow", "Tokens held separately to pay keepers after successful work."],
  ["Slippage", "The difference between the expected and actual result of a move."],
  ["Rebalance", "Moving liquidity into a new price range."],
  ["Stake", "Funds a keeper locks as a commitment to the protocol rules."],
  ["Concentrated liquidity", "A deposit that earns fees only while the price stays inside the range you chose."],
  ["Round", "A period when keepers can submit proposals for one position. Only the selected keeper may execute."],
];

export default function LearnPage() {
  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-8 px-5 pt-6 sm:px-8">
      <PageHeader
        eyebrow="Learn"
        title="The words on this site"
        description="You can read this before connecting a wallet. A wallet is required only when a button asks you to sign."
      />
      <WalletNetworkGuide detailed />
      <div className="grid grid-cols-1 gap-3">
        {terms.map(([word, meaning]) => (
          <Card key={word} className="p-5">
            <details>
              <summary className="cursor-pointer text-base font-semibold text-ink">{word}</summary>
              <p className="mt-3 text-sm leading-relaxed text-ink-muted">{meaning}</p>
            </details>
          </Card>
        ))}
      </div>
    </div>
  );
}
