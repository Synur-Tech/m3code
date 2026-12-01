import type { ReactNode } from "react";

import { deactivateCloudRelayAccount } from "./cloudAccountService";

// Clerk has been removed from this fork; drop any persisted cloud registration.
deactivateCloudRelayAccount();

const SIGNED_OUT_CLOUD_AUTH = {
  isLoaded: true as const,
  isSignedIn: false as const,
  userId: null as string | null,
  getToken: async (_options?: unknown): Promise<string | null> => null,
};

const SIGNED_OUT_CLOUD_USER = {
  isLoaded: true as const,
  isSignedIn: false as const,
  user: null as {
    readonly primaryEmailAddress?: { readonly emailAddress?: string } | null;
    readonly fullName?: string | null;
    readonly username?: string | null;
    readonly imageUrl?: string | null;
  } | null,
};

// oxlint-disable-next-line t3code/no-hookless-use-function -- Clerk removed; static stub preserves hook API and reference stability.
export function useCloudAuth(_options?: { readonly treatPendingAsSignedOut?: boolean }) {
  return SIGNED_OUT_CLOUD_AUTH;
}

// oxlint-disable-next-line t3code/no-hookless-use-function -- Clerk removed; static stub preserves hook API and reference stability.
export function useCloudUser() {
  return SIGNED_OUT_CLOUD_USER;
}

export function CloudAuthProvider(props: { readonly children: ReactNode }) {
  return props.children;
}
