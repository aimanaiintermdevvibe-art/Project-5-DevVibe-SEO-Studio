/** Request time for server components (each request renders once, so this is stable per render). */
export function requestNow(): number {
  return Date.now();
}
