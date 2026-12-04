/**
 * The server's `IssueTrackerHost`: standalone tracker credentials out of the secret store, one
 * per tracker account. The first account's name is stable across releases so a saved key
 * survives upgrades.
 *
 * @module issue/IssueTrackerHostLive
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { IssueTrackerAccountId, IssueTrackerKind } from "@t3tools/contracts";
import {
  IssueTrackerError,
  type IssueTrackerCredential,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import {
  VIKUNJA_KIND,
  VIKUNJA_SERVER_URL_FIELD,
} from "@t3tools/issue-tracker-vikunja/shared/issueUrl";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

export function issueTrackerSecretName(
  tracker: IssueTrackerKind,
  accountId: IssueTrackerAccountId | null = null,
): string {
  const kind = Buffer.from(tracker, "utf8").toString("base64url");
  return accountId === null
    ? `issue-tracker-${kind}-token`
    : `issue-tracker-${kind}-account-${accountId}-token`;
}

export function issueTrackerBaseUrlSecretName(
  tracker: IssueTrackerKind,
  accountId: IssueTrackerAccountId | null = null,
): string {
  const kind = Buffer.from(tracker, "utf8").toString("base64url");
  return accountId === null
    ? `issue-tracker-${kind}-base-url`
    : `issue-tracker-${kind}-account-${accountId}-base-url`;
}

const StoredCredential = Schema.fromJsonString(
  Schema.Struct({ token: Schema.String, fields: Schema.Record(Schema.String, Schema.String) }),
);
const decodeStored = Schema.decodeUnknownOption(StoredCredential);
const encodeStored = Schema.encodeSync(StoredCredential);
const decoder = new TextDecoder();
const encoder = new TextEncoder();

/**
 * A key alone is stored as itself, which is how Linear's was saved before trackers had fields;
 * one with fields is stored as JSON, which no API key reads as.
 */
export function encodeIssueTrackerCredential(credential: IssueTrackerCredential): Uint8Array {
  return encoder.encode(
    Object.keys(credential.fields).length === 0 ? credential.token : encodeStored(credential),
  );
}

export function decodeIssueTrackerCredential(bytes: Uint8Array): IssueTrackerCredential {
  const text = decoder.decode(bytes);
  return Option.getOrElse(decodeStored(text), () => ({ token: text, fields: {} }));
}

/**
 * An account's saved credential. A Vikunja account saved before its server URL was a credential
 * field reads that URL from the secret it was kept in; a URL saved as a field wins.
 */
export const readIssueTrackerCredential = Effect.fn("IssueTrackerHostLive.readCredential")(
  function* (
    secrets: ServerSecretStore.ServerSecretStore["Service"],
    tracker: IssueTrackerKind,
    accountId: IssueTrackerAccountId | null,
  ) {
    const stored = yield* secrets.get(issueTrackerSecretName(tracker, accountId));
    if (Option.isNone(stored)) return Option.none<IssueTrackerCredential>();
    const credential = decodeIssueTrackerCredential(stored.value);
    if (tracker !== VIKUNJA_KIND || credential.fields[VIKUNJA_SERVER_URL_FIELD] !== undefined) {
      return Option.some(credential);
    }
    const legacyBaseUrl = yield* secrets.get(issueTrackerBaseUrlSecretName(tracker, accountId));
    if (Option.isNone(legacyBaseUrl)) return Option.some(credential);
    return Option.some<IssueTrackerCredential>({
      ...credential,
      fields: {
        ...credential.fields,
        [VIKUNJA_SERVER_URL_FIELD]: decoder.decode(legacyBaseUrl.value),
      },
    });
  },
);

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  return IssueTrackerHost.IssueTrackerHost.of({
    credentials: {
      get: (tracker) =>
        Effect.flatMap(IssueTrackerHost.IssueTrackerAccount, (accountId) =>
          readIssueTrackerCredential(secrets, tracker, accountId),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new IssueTrackerError({
                tracker,
                operation: "readCredential",
                reason: "failed",
                detail: "The stored credential could not be read.",
                cause,
              }),
          ),
        ),
    },
  });
});

export const layer = Layer.effect(IssueTrackerHost.IssueTrackerHost, make);
