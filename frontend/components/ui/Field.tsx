"use client";

import {useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes} from "react";

const control =
  "w-full rounded-xl border border-line bg-white px-4 py-3.5 text-base text-ink placeholder:text-ink-muted/50 " +
  "outline-none transition-colors focus:border-ink/50";

interface FieldProps {
  label: string;
  /** A short note that stays visible, such as a balance or a unit. */
  hint?: string;
  children: ReactNode;
  className?: string;
}

function splitHint(hint: string): {visible?: string; more?: string} {
  const text = hint.trim();
  if (text.length <= 120) return {visible: text};
  const period = text.indexOf(". ");
  if (period >= 24 && period <= 110) {
    return {visible: text.slice(0, period + 1), more: text.slice(period + 2)};
  }
  return {more: text};
}

export function Field({label, hint, children, className = ""}: FieldProps) {
  const helpId = useId();
  const parts = hint ? splitHint(hint) : {};
  return (
    <div className={`flex flex-col gap-2.5 ${className}`}>
      <label className="flex flex-col gap-2">
        <span className="text-[15px] font-medium tracking-tight text-ink">{label}</span>
        {children}
      </label>
      {parts.visible && <p className="text-sm leading-relaxed text-ink-muted">{parts.visible}</p>}
      {parts.more && (
        <details className="group">
          <summary className="cursor-pointer list-none text-sm font-medium text-ink underline decoration-line underline-offset-4">
            <span className="group-open:hidden">Why this matters</span>
            <span className="hidden group-open:inline">Hide explanation</span>
          </summary>
          <p id={helpId} className="mt-2 text-sm leading-relaxed text-ink-muted">
            {parts.more}
          </p>
        </details>
      )}
    </div>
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
