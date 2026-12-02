"use client";

import { useFormStatus } from "react-dom";
import type { ReactNode } from "react";

/** Button that disables itself and shows a working label while its form's action runs. */
export function SubmitButton({
  children,
  pending,
  className = "btn",
  name,
  value,
  disabled,
  confirm,
}: {
  children: ReactNode;
  pending?: string;
  className?: string;
  name?: string;
  value?: string;
  disabled?: boolean;
  confirm?: string;
}) {
  const status = useFormStatus();
  const busy = status.pending;
  return (
    <button
      type="submit"
      className={className}
      name={name}
      value={value}
      disabled={busy || disabled}
      aria-busy={busy}
      onClick={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {busy ? (pending ?? "Working…") : children}
    </button>
  );
}
