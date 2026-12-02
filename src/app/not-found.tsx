import Link from "next/link";

export default function NotFound() {
  return (
    <div className="login-wrap">
      <div className="card login">
        <h1>Not found</h1>
        <p className="muted">This page or post doesn&apos;t exist (it may have been deleted).</p>
        <Link className="btn" href="/">
          Back to the dashboard
        </Link>
      </div>
    </div>
  );
}
