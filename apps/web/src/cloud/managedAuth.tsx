import { setManagedRelaySession } from "@t3tools/client-runtime/relay";
import type { ReactNode } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";

export function deactivateManagedRelayAuthentication(): void {
  setManagedRelaySession(appAtomRegistry, null);
}

export function activateManagedRelayAuthentication(
  accountId: string,
  readClerkToken: () => Promise<string | null>,
): void {
  setManagedRelaySession(appAtomRegistry, {
    accountId,
    readClerkToken,
  });
}

const SIGNED_OUT_CLOUD_AUTH = {
  isLoaded: true as const,
  isSignedIn: false as const,
  userId: null as string | null,
  getToken: async (_options?: unknown): Promise<string | null> => null,
};

const SIGNED_OUT_CLOUD_CLIENT = {
  status: "ready" as const,
  session: null,
  openSignIn: (_props?: unknown) => {},
  signOut: async (_options?: unknown) => {},
  openUserProfile: (_props?: unknown) => {},
};

/** Clerk has been removed from this fork; cloud auth is permanently signed out. */
// oxlint-disable-next-line t3code/no-hookless-use-function -- Clerk removed; static stub preserves hook API and reference stability.
export function useCloudAuth(_options?: { readonly treatPendingAsSignedOut?: boolean }) {
  return SIGNED_OUT_CLOUD_AUTH;
}

// oxlint-disable-next-line t3code/no-hookless-use-function -- Clerk removed; static stub preserves hook API and reference stability.
export function useCloudClient() {
  return SIGNED_OUT_CLOUD_CLIENT;
}

export function ManagedRelayAuthProvider({ children }: { readonly children: ReactNode }) {
  return children;
}
