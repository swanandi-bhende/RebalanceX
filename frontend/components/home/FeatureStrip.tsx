export const featureItems = [
  {icon: "gavel", label: "Deterministic scoring"},
  {icon: "shield", label: "Hook-enforced execution"},
  {icon: "bolt", label: "Permissionless rounds"},
  {icon: "toll", label: "Bonded keepers"},
  {icon: "lock", label: "LP keeps custody"},
  {icon: "history", label: "Onchain audit trail"},
] as const;

function Track({copy, hidden}: {copy: number; hidden?: boolean}) {
  return (
    <ul className="feature-marquee-track" aria-hidden={hidden || undefined}>
      {featureItems.map((item) => (
        <li key={`${copy}-${item.label}`} className="feature-marquee-item">
          <span className="material-symbols-outlined feature-marquee-icon" aria-hidden>
            {item.icon}
          </span>
          <span>{item.label}</span>
        </li>
      ))}
    </ul>
  );
}

/** Seamless two-track marquee. Reduced motion renders one wrapping row and drops the duplicate. */
export function FeatureStrip() {
  return (
    <section className="feature-marquee mb-32 mt-4 w-full py-4" aria-label="Rules enforced by contracts">
      <div className="feature-marquee-row">
        <Track copy={0} />
        <Track copy={1} hidden />
      </div>
    </section>
  );
}
