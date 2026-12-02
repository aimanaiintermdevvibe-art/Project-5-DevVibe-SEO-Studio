"use client";

import { useActionState } from "react";
import { loginAction } from "@/app/actions";

export function LoginForm() {
  const [state, action, pending] = useActionState(loginAction, null);
  return (
    <form action={action} className="stack">
      <label className="field">
        Email
        <input type="email" name="email" autoComplete="username" required autoFocus />
      </label>
      <label className="field">
        Password
        <input type="password" name="password" autoComplete="current-password" required />
      </label>
      <button className="btn lg" disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </button>
      {state?.error ? (
        <p className="form-msg err" role="alert">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
