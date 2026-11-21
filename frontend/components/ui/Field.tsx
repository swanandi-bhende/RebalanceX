import type {InputHTMLAttributes, ReactNode, SelectHTMLAttributes} from "react";

const control =
  "w-full rounded-xl border border-line bg-surface px-4 py-3 text-sm text-ink placeholder:text-ink-muted/60 " +
  "outline-none transition-colors focus:border-ink/40 focus:bg-white";

interface FieldProps {
  label: string;
  hint?: string;
  children: ReactNode;
  className?: string;
}

export function Field({label, hint, children, className = ""}: FieldProps) {
  return (
    <label className={`flex flex-col gap-2 ${className}`}>
      <span className="text-[10px] font-semibold uppercase tracking-widest text-ink-muted">{label}</span>
      {children}
      {hint && <span className="text-[11px] leading-snug text-ink-muted/80">{hint}</span>}
    </label>
  );
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const {className = "", ...rest} = props;
  return <input className={`${control} ${className}`} {...rest} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  const {className = "", children, ...rest} = props;
  return (
    <select className={`${control} ${className}`} {...rest}>
      {children}
    </select>
  );
}
