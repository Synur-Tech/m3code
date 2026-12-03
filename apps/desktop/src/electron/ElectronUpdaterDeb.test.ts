// @effect-diagnostics nodeBuiltinImport:off -- A synchronous fs watcher proves the main thread stays free.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { autoUpdater, DebUpdater } from "electron-updater";
import * as NodeFS from "node:fs";
import { vi } from "vite-plus/test";

// electron-updater requires Electron natively and picks its autoUpdater class from
// resources/package-type the first time the singleton is read.
const electronApp = vi.hoisted(() => {
  const NodeModule = process.getBuiltinModule("node:module");
  const NodeEvents = process.getBuiltinModule("node:events");
  const NodeHoistedFS = process.getBuiltinModule("node:fs");
  const NodeOs = process.getBuiltinModule("node:os");
  const NodePath = process.getBuiltinModule("node:path");
  const require = NodeModule.createRequire(import.meta.url);
  const electronPath = NodeModule.createRequire(require.resolve("electron-updater")).resolve(
    "electron",
  );
  const resourcesPath = NodeHoistedFS.mkdtempSync(
    NodePath.join(NodeOs.tmpdir(), "t3-deb-resources-"),
  );
  NodeHoistedFS.writeFileSync(NodePath.join(resourcesPath, "package-type"), "deb");
  Object.assign(process, { resourcesPath });
  const state = { relaunches: 0, onQuit: (): void => undefined };
  const electronModule = new NodeModule.Module(electronPath);
  electronModule.filename = electronPath;
  electronModule.loaded = true;
  electronModule.exports = {
    app: {
      getVersion: () => "1.0.0",
      getName: () => "T3 Code",
      isPackaged: true,
      relaunch: () => {
        state.relaunches += 1;
      },
      quit: () => state.onQuit(),
      once: () => undefined,
    },
    autoUpdater: new NodeEvents.EventEmitter(),
  };
  require.cache[electronPath] = electronModule;
  return state;
});

// The real lookup only searches system directories, where the fake pkexec and dpkg cannot live.
// CI containers can run as root; the install always goes through the fake pkexec.
const fakeSystem = vi.hoisted(() => ({ binaryDirs: [] as Array<string> }));
vi.mock("./privilegedDebInstall.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./privilegedDebInstall.ts")>();
  return {
    ...actual,
    privilegedCommand: (commandWithArgs: ReadonlyArray<string>) =>
      actual.privilegedCommand(commandWithArgs, false, fakeSystem.binaryDirs),
  };
});

import * as ElectronUpdater from "./ElectronUpdater.ts";
import { PRIVILEGED_ENV_KEYS } from "./privilegedDebInstall.ts";

const inheritedPath = process.env.PATH ?? "";
const LEAK_CANARIES = {
  NODE_OPTIONS: "--no-warnings",
  LD_PRELOAD: "",
  ANTHROPIC_API_KEY: "canary-secret",
  SUDO_ASKPASS: "/nonexistent/askpass",
};

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "ElectronUpdater .deb install",
  () => {
    it.live("installs off the main thread with a minimal root env, then quits", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-deb-install-" });
        const bin = path.join(dir, "bin");
        const startedPath = path.join(dir, "started");
        const releasedPath = path.join(dir, "released");
        const installedPath = path.join(dir, "installed");
        const invocationPath = path.join(dir, "invocation");
        const environPath = path.join(dir, "environ");
        const debPath = path.join(dir, "t3-code_1.0.1_amd64.deb");
        yield* fileSystem.makeDirectory(bin);
        fakeSystem.binaryDirs = [bin];
        const tools = {
          pkexec: `printf '%s\\n' "$0" "$@" > '${invocationPath}'\ncat /proc/$$/environ > '${environPath}'\n[ "$1" = --disable-internal-agent ] && shift\nexec "$@"`,
          // Blocks on one read of a FIFO that only the main event loop's watcher writes to. The
          // read's bound only lets a blocked main thread (the bug) fail instead of hanging forever.
          dpkg: `mkfifo '${releasedPath}'\nexec 3<>'${releasedPath}'\ntouch '${startedPath}'\nread -t 10 _ <&3 || exit 1\necho "$@" > '${installedPath}'`,
          "apt-get": "exit 1",
        };
        for (const [name, script] of Object.entries(tools)) {
          yield* fileSystem.writeFileString(path.join(bin, name), `#!/bin/bash\n${script}\n`);
          yield* fileSystem.chmod(path.join(bin, name), 0o755);
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            vi.stubEnv("PATH", `${bin}:${inheritedPath}`);
            for (const [key, value] of Object.entries(LEAK_CANARIES)) vi.stubEnv(key, value);
          }),
          () => Effect.sync(() => vi.unstubAllEnvs()),
        );

        assert.instanceOf(autoUpdater, DebUpdater);
        autoUpdater.logger = null;
        Object.assign(autoUpdater, {
          downloadedUpdateHelper: {
            file: debPath,
            downloadedFileInfo: { isAdminRightsRequired: false },
          },
        });
        const quit = yield* Deferred.make<void>();
        electronApp.onQuit = () => Deferred.doneUnsafe(quit, Effect.void);

        // The watcher fires only if the main thread is free while dpkg runs.
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            NodeFS.watch(dir, (_event, name) => {
              if (name !== "started") return;
              // Non-blocking: once dpkg has given up there is no reader, and the open fails instead
              // of wedging the main thread.
              try {
                const fifo = NodeFS.openSync(
                  releasedPath,
                  NodeFS.constants.O_WRONLY | NodeFS.constants.O_NONBLOCK,
                );
                NodeFS.writeSync(fifo, "\n");
                NodeFS.closeSync(fifo);
              } catch {}
            }),
          ),
          (watcher) => Effect.sync(() => watcher.close()),
        );

        const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
        yield* electronUpdater.quitAndInstall({ isSilent: true, isForceRunAfter: true });
        yield* Deferred.await(quit);

        assert.strictEqual(
          (yield* fileSystem.readFileString(installedPath)).trim(),
          `-i ${debPath}`,
        );
        assert.deepStrictEqual(
          (yield* fileSystem.readFileString(invocationPath)).trimEnd().split("\n"),
          [
            path.join(bin, "pkexec"),
            "--disable-internal-agent",
            path.join(bin, "dpkg"),
            "-i",
            debPath,
          ],
        );
        const environKeys = (yield* fileSystem.readFileString(environPath))
          .split("\0")
          .filter((entry) => entry !== "")
          .map((entry) => entry.slice(0, entry.indexOf("=")));
        const allowedKeys = new Set<string>(["PATH", ...PRIVILEGED_ENV_KEYS]);
        assert.deepStrictEqual(
          environKeys.filter((key) => !allowedKeys.has(key)),
          [],
        );
        for (const canary of Object.keys(LEAK_CANARIES)) assert.notInclude(environKeys, canary);
        assert.strictEqual(electronApp.relaunches, 1);
      }).pipe(Effect.provide([ElectronUpdater.layer, NodeServices.layer])),
    );
  },
);
