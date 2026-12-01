import type { ReactNode } from "react";

export type T3ConnectAccountPageUrl = "mobile-clients" | "t3-connect" | "t3-chat";

const EMPTY_ACCOUNT_PAGE: {
  readonly open: ((page?: T3ConnectAccountPageUrl) => void) | null;
  readonly portals: ReactNode;
} = { open: null, portals: null };

// oxlint-disable-next-line t3code/no-hookless-use-function -- Clerk removed; static stub preserves hook API and reference stability.
export function useT3ConnectAccountPage(): {
  readonly open: ((page?: T3ConnectAccountPageUrl) => void) | null;
  readonly portals: ReactNode;
} {
  return EMPTY_ACCOUNT_PAGE;
}
