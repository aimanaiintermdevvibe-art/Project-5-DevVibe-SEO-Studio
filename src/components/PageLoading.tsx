/**
 * Loading state for every signed-in page. Each page folder has a loading.tsx that uses it, so
 * moving between pages (or changing a filter) shows this at once while the server reads the data.
 * Without them, Next.js warns in development that navigations are not instant.
 */
export default function PageLoading() {
  return <div className="loading">Loading…</div>;
}
