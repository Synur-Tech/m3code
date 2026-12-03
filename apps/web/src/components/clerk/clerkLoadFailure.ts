// oxlint-disable-next-line t3code/no-hookless-use-function -- Clerk was removed from this fork; signed-out stub kept so hook call sites stay unchanged.
export function useClerkLoadFailed() {
  return false;
}

export function retryClerkLoad() {
  window.location.reload();
}
