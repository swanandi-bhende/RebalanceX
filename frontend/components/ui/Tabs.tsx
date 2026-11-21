"use client";

interface TabsProps {
  tabs: {id: string; label: string}[];
  active: string;
  onChange: (id: string) => void;
  className?: string;
}

/** Segmented control: pill container on the low surface, white pill for the active item. */
export function Tabs({tabs, active, onChange, className = ""}: TabsProps) {
  return (
    <div className={`no-scrollbar flex max-w-full overflow-x-auto rounded-full border border-line bg-surface-container-low p-1 shadow-sm ${className}`}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onChange(tab.id)}
          className={`whitespace-nowrap rounded-full px-4 py-2 text-sm font-medium transition-colors ${
            active === tab.id ? "bg-surface text-ink shadow-sm" : "text-ink-muted hover:text-ink"
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
