import type { Metadata } from "next";
import { LoginForm } from "./LoginForm";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage() {
  const dev = process.env.NODE_ENV !== "production";
  return (
    <div className="login-wrap">
      <div className="login card">
        <div className="brand">
          <div className="brand-mark">S</div>
          <div>
            <div className="brand-name">SEO Studio</div>
            <div className="brand-sub">Trend-to-post engine</div>
          </div>
        </div>
        <LoginForm />
        {dev ? (
          <div className="notice small">
            Demo accounts: <b>admin@devvibe.demo</b>, <b>writer@devvibe.demo</b>, <b>approver@devvibe.demo</b>. The password is <code>DEMO_PASSWORD</code> in <code>.env.local</code>.
          </div>
        ) : null}
      </div>
    </div>
  );
}
