"use client";

import { useActionState, type ReactNode } from "react";

export type ActionState = { ok?: string; error?: string } | null;
type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

/** A form that shows the server action's success or error message under it. */
export function ActionForm({ action, children, className, id }: { action: Action; children: ReactNode; className?: string; id?: string }) {
  const [state, formAction] = useActionState(action, null);
  return (
    <form action={formAction} className={className} id={id}>
      {children}
      {state?.error ? (
        <p className="form-msg err" role="alert">
          {state.error}
        </p>
      ) : null}
      {state?.ok ? (
        <p className="form-msg ok" aria-live="polite">
          {state.ok}
        </p>
      ) : null}
    </form>
  );
}
