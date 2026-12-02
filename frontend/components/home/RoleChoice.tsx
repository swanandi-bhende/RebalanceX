import {ButtonLink} from "@/components/ui/Button";
import {Card} from "@/components/ui/Card";

const paths = [
  {
    href: "/invest",
    title: "Invest",
    who: "Someone who wants to put capital into liquidity.",
    can: "Read what this protocol actually lets you do. It does not take a deposit into another person's vault.",
    next: "Open the explanation, then become a liquidity provider if you want a position of your own.",
  },
  {
    href: "/dashboard",
    title: "Provide liquidity",
    who: "Someone who wants to own a position and set the rules keepers must follow.",
    can: "Create a mandate or a portfolio, deposit your tokens into a vault you own, and pause or exit later.",
    next: "Open the LP dashboard. Connect a wallet only when you are ready to sign.",
  },
  {
    href: "/keepers",
    title: "Become a keeper",
    who: "An independent operator who wants to compete to manage other people's positions.",
    can: "Register, stake, propose a range, and execute only if you win. Nothing here runs a keeper for you.",
    next: "Read the keeper page, then connect the keeper wallet, not the LP wallet.",
  },
] as const;

export function RoleChoice() {
  return (
    <section className="mx-auto mb-28 w-full max-w-page px-5 sm:px-8">
      <p className="text-label-caps uppercase text-ink-muted">What would you like to do?</p>
      <h2 className="mt-3 max-w-2xl text-[2rem] font-semibold tracking-tight text-ink">Choose a path. You can read all of them before connecting a wallet.</h2>
      <div className="mt-8 grid grid-cols-1 gap-4 lg:grid-cols-3">
        {paths.map((path) => (
          <Card key={path.href} className="flex flex-col gap-4 p-6">
            <h3 className="text-xl font-semibold text-ink">{path.title}</h3>
            <p className="text-sm leading-relaxed text-ink-muted">{path.who}</p>
            <p className="text-sm leading-relaxed text-ink">{path.can}</p>
            <p className="text-sm leading-relaxed text-ink-muted">{path.next}</p>
            <ButtonLink href={path.href} variant="outline" className="mt-auto w-fit">
              {path.title}
            </ButtonLink>
          </Card>
        ))}
      </div>
      <p className="mt-6 text-sm text-ink-muted">
        One wallet can do more than one of these. The site does not create a separate account. A button is available because the contracts allow it, not because a menu said so.
      </p>
    </section>
  );
}
