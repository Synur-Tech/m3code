import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { IssueTrackerAccountId, IssueTrackerKind } from "@t3tools/contracts";

import type * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  decodeIssueTrackerCredential,
  encodeIssueTrackerCredential,
  issueTrackerBaseUrlSecretName,
  issueTrackerSecretName,
  readIssueTrackerCredential,
} from "./IssueTrackerHostLive.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

const VIKUNJA = IssueTrackerKind.make("vikunja");
const JIRA = IssueTrackerKind.make("jira");

const secretsOf = (saved: Record<string, string>) =>
  ({
    get: (name: string) =>
      Effect.succeed(Option.map(Option.fromNullishOr(saved[name]), (value) => bytes(value))),
  }) as unknown as ServerSecretStore.ServerSecretStore["Service"];

describe("issue tracker credential storage", () => {
  it("keeps a key alone as the bare key, the way one was saved before trackers had fields", () => {
    const credential = { token: "lin_api_123", fields: {} };
    expect(encodeIssueTrackerCredential(credential)).toEqual(bytes("lin_api_123"));
    expect(decodeIssueTrackerCredential(bytes("lin_api_123"))).toEqual(credential);
  });

  it("stores a key with its fields and reads both back", () => {
    const credential = {
      token: "tok",
      fields: { site: "acme.atlassian.net", email: "julius@acme.test" },
    };
    expect(decodeIssueTrackerCredential(encodeIssueTrackerCredential(credential))).toEqual(
      credential,
    );
  });

  it.effect("reads a Vikunja URL saved before it was a field from its old secret", () =>
    Effect.gen(function* () {
      const accountId = IssueTrackerAccountId.make("home");
      const secrets = secretsOf({
        [issueTrackerSecretName(VIKUNJA, accountId)]: "tok",
        [issueTrackerBaseUrlSecretName(VIKUNJA, accountId)]: "https://home.vikunja.example",
      });
      expect(yield* readIssueTrackerCredential(secrets, VIKUNJA, accountId)).toEqual(
        Option.some({ token: "tok", fields: { url: "https://home.vikunja.example" } }),
      );
    }),
  );

  it.effect("prefers the URL saved as a field over the old secret", () =>
    Effect.gen(function* () {
      const secrets = secretsOf({
        [issueTrackerSecretName(VIKUNJA)]: new TextDecoder().decode(
          encodeIssueTrackerCredential({
            token: "tok",
            fields: { url: "https://new.vikunja.example" },
          }),
        ),
        [issueTrackerBaseUrlSecretName(VIKUNJA)]: "https://old.vikunja.example",
      });
      expect(yield* readIssueTrackerCredential(secrets, VIKUNJA, null)).toEqual(
        Option.some({ token: "tok", fields: { url: "https://new.vikunja.example" } }),
      );
    }),
  );

  it.effect("gives no other tracker a URL field, and no account without a credential", () =>
    Effect.gen(function* () {
      const secrets = secretsOf({
        [issueTrackerSecretName(JIRA)]: "tok",
        [issueTrackerBaseUrlSecretName(JIRA)]: "https://stray.example",
        [issueTrackerBaseUrlSecretName(VIKUNJA)]: "https://orphan.vikunja.example",
      });
      expect(yield* readIssueTrackerCredential(secrets, JIRA, null)).toEqual(
        Option.some({ token: "tok", fields: {} }),
      );
      expect(yield* readIssueTrackerCredential(secrets, VIKUNJA, null)).toEqual(Option.none());
    }),
  );
});
