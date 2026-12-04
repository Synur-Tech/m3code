/**
 * Standalone issue trackers as Settings manages them: one credential per tracker account in the
 * secret store, and the per-project binding that puts an account's scope beside the project's
 * git-host issues. A tracker's first account predates accounts and has no id; each added one
 * gets its own. Disconnecting an account clears the bindings that pointed at it.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  IssueTrackerAccountId,
  IssueTrackerConnectionError,
  IssueTrackerKind,
  type IssueTrackerBindProjectInput,
  type IssueTrackerConnectInput,
  type IssueTrackerConnection,
  type IssueTrackerConnectionList,
} from "@t3tools/contracts";
import type {
  IssueTrackerCredential,
  StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import * as IssueService from "./IssueService.ts";
import {
  encodeIssueTrackerCredential,
  issueTrackerBaseUrlSecretName,
  issueTrackerSecretName,
  readIssueTrackerCredential,
} from "./IssueTrackerHostLive.ts";
import * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";

/** What removing a tracker's credential needs to know of it, switched on or not. */
type RemovableTracker = Pick<StandaloneIssueTrackerApi, "kind" | "standalone">;

const sameCredential = (left: IssueTrackerCredential, right: IssueTrackerCredential) =>
  left.token === right.token &&
  Object.keys(left.fields).length === Object.keys(right.fields).length &&
  Object.entries(left.fields).every(([key, value]) => right.fields[key] === value);

export class IssueTrackerConnections extends Context.Service<
  IssueTrackerConnections,
  {
    /** Every standalone tracker account, each probed against its stored credential, and the bindings. */
    readonly list: Effect.Effect<IssueTrackerConnectionList, IssueTrackerConnectionError>;
    /**
     * Vets the credential with the tracker and stores it only when the tracker accepts it. A null
     * token removes the stored one and unbinds every project that pointed at the account.
     */
    readonly connect: (
      input: IssueTrackerConnectInput,
    ) => Effect.Effect<IssueTrackerConnection, IssueTrackerConnectionError>;
    /** Binds a project to one of an account's scopes, or unbinds it with a null binding. */
    readonly bindProject: (
      input: IssueTrackerBindProjectInput,
    ) => Effect.Effect<void, IssueTrackerConnectionError>;
  }
>()("t3/issue/IssueTrackerConnections") {}

const make = Effect.gen(function* () {
  const registry = yield* IssueTrackerRegistry.IssueTrackerRegistry;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const bindings = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;
  // Account checks, credential writes, and removals run one at a time, so a removal cannot land
  // between a check and the write that relied on it.
  const accountLock = yield* Semaphore.make(1);
  const random = yield* SecureRandom.SecureRandom;

  const requireTracker = (
    tracker: IssueTrackerKind,
  ): Effect.Effect<StandaloneIssueTrackerApi, IssueTrackerConnectionError> => {
    const found = registry.standalone.find((api) => api.kind === tracker);
    if (found !== undefined) return Effect.succeed(found);
    const optInFlag = registry.switchedOff(tracker)?.flag ?? null;
    return Effect.fail(
      new IssueTrackerConnectionError({
        tracker,
        reason: "unknown-tracker",
        detail:
          optInFlag === null
            ? "This server has no such issue tracker."
            : `This issue tracker is off on this server. Add ${optInFlag} to T3CODE_FEATURE_FLAGS and restart the server to turn it on.`,
      }),
    );
  };

  /** A switched-off tracker still gives up its saved credentials; only connecting is refused. */
  const requireRemovableTracker = (
    tracker: IssueTrackerKind,
  ): Effect.Effect<RemovableTracker, IssueTrackerConnectionError> => {
    const switchedOff = registry.switchedOff(tracker);
    return switchedOff === null
      ? requireTracker(tracker)
      : Effect.succeed({ kind: tracker, standalone: switchedOff.descriptor });
  };

  /** The kind an error about no tracker in particular is filed under. */
  const anyTracker = registry.standalone[0]?.kind ?? IssueTrackerKind.make("none");

  const secretFailure = (tracker: IssueTrackerKind, detail: string) => (cause: unknown) =>
    new IssueTrackerConnectionError({ tracker, reason: "failed", detail, cause });

  const accountFields = (accountId: IssueTrackerAccountId | null) =>
    accountId === null ? {} : { accountId };

  const disconnected = (
    api: RemovableTracker,
    accountId: IssueTrackerAccountId | null,
  ): IssueTrackerConnection => ({
    ...api.standalone,
    ...accountFields(accountId),
    connected: false,
    account: null,
    detail: null,
    scopes: [],
  });

  const requireAccount = Effect.fn("IssueTrackerConnections.requireAccount")(function* (
    tracker: IssueTrackerKind,
    accountId: IssueTrackerAccountId | undefined,
  ) {
    if (accountId === undefined) return null;
    const saved = yield* bindings.listAccounts.pipe(
      Effect.mapError(secretFailure(tracker, "The saved accounts could not be read.")),
    );
    if (saved.some((account) => account.tracker === tracker && account.accountId === accountId))
      return accountId;
    return yield* new IssueTrackerConnectionError({
      tracker,
      reason: "failed",
      detail: "This account is not saved on the server.",
    });
  });

  /** The tracker's view of a stored credential; a refusal is status, not a failure. */
  const status = (
    api: StandaloneIssueTrackerApi,
    accountId: IssueTrackerAccountId | null,
    credential: IssueTrackerCredential,
  ) =>
    api.probeCredential(credential).pipe(
      Effect.map((probe): IssueTrackerConnection => ({
        ...api.standalone,
        ...accountFields(accountId),
        ...(probe.host === undefined ? {} : { host: probe.host }),
        connected: true,
        account: probe.account,
        detail: null,
        ...(probe.baseUrl === undefined ? {} : { baseUrl: probe.baseUrl }),
        ...(probe.workspace === undefined ? {} : { workspace: probe.workspace }),
        scopes: probe.scopes,
        fields: credential.fields,
      })),
      Effect.catch((error) =>
        Effect.succeed<IssueTrackerConnection>({
          ...api.standalone,
          ...accountFields(accountId),
          connected: true,
          account: null,
          detail: IssueService.trackerDetail(error),
          scopes: [],
          fields: credential.fields,
        }),
      ),
    );

  const storedCredential = (
    api: StandaloneIssueTrackerApi,
    accountId: IssueTrackerAccountId | null,
  ) =>
    readIssueTrackerCredential(secrets, api.kind, accountId).pipe(
      Effect.mapError(secretFailure(api.kind, "The stored credential could not be read.")),
    );

  const current = (api: StandaloneIssueTrackerApi, accountId: IssueTrackerAccountId | null) =>
    storedCredential(api, accountId).pipe(
      Effect.flatMap((stored) =>
        Option.isNone(stored)
          ? Effect.succeed(disconnected(api, accountId))
          : status(api, accountId, stored.value),
      ),
    );

  const list: IssueTrackerConnections["Service"]["list"] = Effect.all({
    trackers: Effect.forEach(registry.standalone, (api) => current(api, null), { concurrency: 4 }),
    accounts: bindings.listAccounts.pipe(
      Effect.mapError(secretFailure(anyTracker, "The saved accounts could not be read.")),
      Effect.flatMap((accounts) =>
        Effect.forEach(
          accounts.flatMap((account) => {
            const api = registry.standalone.find((tracker) => tracker.kind === account.tracker);
            return api === undefined ? [] : [{ api, accountId: account.accountId }];
          }),
          ({ api, accountId }) => current(api, accountId),
          { concurrency: 4 },
        ),
      ),
    ),
    bindings: bindings.list().pipe(
      // No single tracker is at fault; the first registered one carries the report.
      Effect.mapError(secretFailure(anyTracker, "The project bindings could not be read.")),
    ),
  }).pipe(
    Effect.map(({ trackers, accounts, bindings: bound }) => {
      const all = [...bound];
      return {
        trackers,
        accounts,
        bindings: Object.fromEntries(all.filter(([, binding]) => binding.accountId === undefined)),
        accountBindings: Object.fromEntries(
          all.filter(([, binding]) => binding.accountId !== undefined),
        ),
      };
    }),
  );

  const disconnect = Effect.fn("IssueTrackerConnections.disconnect")(function* (
    api: RemovableTracker,
    accountId: IssueTrackerAccountId | null,
  ) {
    yield* secrets
      .remove(issueTrackerSecretName(api.kind, accountId))
      .pipe(Effect.mapError(secretFailure(api.kind, "The credential could not be removed.")));
    yield* secrets
      .remove(issueTrackerBaseUrlSecretName(api.kind, accountId))
      .pipe(Effect.mapError(secretFailure(api.kind, "The server URL could not be removed.")));
    // Bindings to an account nobody is signed into would only produce errors in every listing.
    yield* bindings
      .removeAccount({ tracker: api.kind, accountId })
      .pipe(Effect.mapError(secretFailure(api.kind, "The project bindings could not be cleared.")));
    return disconnected(api, accountId);
  });

  /** Whether another of the tracker's accounts already holds this exact credential. */
  const heldElsewhere = Effect.fn("IssueTrackerConnections.heldElsewhere")(function* (
    api: StandaloneIssueTrackerApi,
    accountId: IssueTrackerAccountId | null,
    credential: IssueTrackerCredential,
  ) {
    const saved = yield* bindings.listAccounts.pipe(
      Effect.mapError(secretFailure(api.kind, "The saved accounts could not be read.")),
    );
    const others = [
      null,
      ...saved
        .filter((account) => account.tracker === api.kind)
        .map((account) => account.accountId),
    ].filter((other) => other !== accountId);
    for (const other of others) {
      const stored = yield* storedCredential(api, other);
      if (Option.isSome(stored) && sameCredential(stored.value, credential)) return true;
    }
    return false;
  });

  const connect: IssueTrackerConnections["Service"]["connect"] = Effect.fn(
    "IssueTrackerConnections.connect",
  )(function* (input) {
    const addAccount = input.addAccount === true;
    const token = input.token;
    if (token === null) {
      const removable = yield* requireRemovableTracker(input.tracker);
      if (addAccount) {
        return yield* new IssueTrackerConnectionError({
          tracker: input.tracker,
          reason: "failed",
          detail: "A new account needs a credential.",
        });
      }
      return yield* accountLock.withPermits(1)(
        Effect.flatMap(requireAccount(removable.kind, input.accountId), (existing) =>
          disconnect(removable, existing),
        ),
      );
    }
    const api = yield* requireTracker(input.tracker);
    const savedFields: Readonly<Record<string, string>> = addAccount
      ? {}
      : Option.match(yield* storedCredential(api, input.accountId ?? null), {
          onNone: () => ({}),
          onSome: (saved) => saved.fields,
        });
    // A field left out keeps its saved value; the tracker's probe refuses one it still lacks.
    const credential: IssueTrackerCredential = {
      token,
      fields: Object.fromEntries(
        (api.standalone.credential.fields ?? []).flatMap((field) => {
          const value = input.fields?.[field.key] ?? savedFields[field.key];
          return value === undefined ? [] : [[field.key, value] as const];
        }),
      ),
    };
    // The tracker is asked before the lock, so a slow probe never holds up other settings.
    const probed = yield* api.probeCredential(credential).pipe(
      Effect.mapError(
        (error) =>
          new IssueTrackerConnectionError({
            tracker: input.tracker,
            reason: error.reason === "unauthenticated" ? "rejected" : "failed",
            detail: IssueService.trackerDetail(error),
            cause: error,
          }),
      ),
    );
    const accountId = yield* accountLock.withPermits(1)(
      Effect.gen(function* () {
        const accountId = addAccount
          ? IssueTrackerAccountId.make(
              yield* random
                .uuidV4()
                .pipe(
                  Effect.mapError(secretFailure(api.kind, "The account could not be created.")),
                ),
            )
          : yield* requireAccount(api.kind, input.accountId);
        if (yield* heldElsewhere(api, accountId, credential)) {
          return yield* new IssueTrackerConnectionError({
            tracker: input.tracker,
            reason: "failed",
            detail: "This credential is already connected as another account.",
          });
        }
        yield* secrets
          .set(
            issueTrackerSecretName(api.kind, accountId),
            encodeIssueTrackerCredential(credential),
          )
          .pipe(Effect.mapError(secretFailure(api.kind, "The credential could not be stored.")));
        if (addAccount && accountId !== null) {
          const createdAt = DateTime.formatIso(yield* DateTime.now);
          yield* bindings.addAccount({ tracker: api.kind, accountId, createdAt }).pipe(
            Effect.tapError(() =>
              Effect.ignore(secrets.remove(issueTrackerSecretName(api.kind, accountId))),
            ),
            Effect.mapError(secretFailure(api.kind, "The account could not be saved.")),
          );
        }
        return accountId;
      }),
    );
    return {
      ...api.standalone,
      ...accountFields(accountId),
      ...(probed.host === undefined ? {} : { host: probed.host }),
      connected: true,
      account: probed.account,
      detail: null,
      ...(probed.baseUrl === undefined ? {} : { baseUrl: probed.baseUrl }),
      ...(probed.workspace === undefined ? {} : { workspace: probed.workspace }),
      scopes: probed.scopes,
      fields: credential.fields,
    };
  });

  const bindProject: IssueTrackerConnections["Service"]["bindProject"] = Effect.fn(
    "IssueTrackerConnections.bindProject",
  )(function* (input) {
    if (input.binding === null) {
      // Older clients cannot see a project bound with an added account and offer it as unbound;
      // an unbind that does not name the binding's account leaves it alone.
      const current = (yield* bindings
        .list(input.projectId)
        .pipe(
          Effect.mapError(secretFailure(anyTracker, "The project bindings could not be read.")),
        )).get(input.projectId);
      if (current !== undefined && current.accountId !== input.accountId) return;
    } else {
      yield* requireAccount(
        (yield* requireTracker(input.binding.tracker)).kind,
        input.binding.accountId,
      );
    }
    // Unbinding names no tracker; the first registered one carries any report.
    const tracker = input.binding?.tracker ?? anyTracker;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    yield* bindings
      .set({ projectId: input.projectId, binding: input.binding, updatedAt })
      .pipe(Effect.mapError(secretFailure(tracker, "The project binding could not be saved.")));
  }, accountLock.withPermits(1));

  return IssueTrackerConnections.of({ list, connect, bindProject });
});

export const layer = Layer.effect(IssueTrackerConnections, make);
