import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  PRIVILEGED_ENV_KEYS,
  privilegedCommand,
  privilegedEnv,
  resolveSystemBinary,
} from "./privilegedDebInstall.ts";

const makeSystemDir = (executables: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-privileged-" });
    for (const name of executables) {
      yield* fileSystem.writeFileString(path.join(dir, name), "#!/bin/sh\n");
      yield* fileSystem.chmod(path.join(dir, name), 0o755);
    }
    return { dir, path };
  });

describe("privilegedEnv", () => {
  it("passes only defined allowlisted keys and a fixed system PATH", () => {
    const env = privilegedEnv({
      HOME: "/home/user",
      DISPLAY: ":0",
      XAUTHORITY: undefined,
      PATH: "/tmp/evil:/usr/bin",
      NODE_OPTIONS: "--require /tmp/evil.js",
      LD_PRELOAD: "/tmp/evil.so",
      LD_LIBRARY_PATH: "/tmp",
      BASH_ENV: "/tmp/evil.sh",
      ENV: "/tmp/evil.sh",
      SUDO_ASKPASS: "/tmp/askpass",
      DBUS_SYSTEM_BUS_ADDRESS: "unix:path=/tmp/bus",
      ANTHROPIC_API_KEY: "secret",
    });

    assert.deepStrictEqual(env, {
      PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      HOME: "/home/user",
      DISPLAY: ":0",
    });
    const allowedKeys = new Set<string>(["PATH", ...PRIVILEGED_ENV_KEYS]);
    for (const key of Object.keys(env)) assert.isTrue(allowedKeys.has(key), key);
  });
});

const isWindowsHost = HostProcess.Platform.defaultValue() === "win32";

describe.skipIf(isWindowsHost)("privilegedCommand", () => {
  it.effect("runs the absolute program through absolute pkexec", () =>
    Effect.gen(function* () {
      const { dir, path } = yield* makeSystemDir(["pkexec", "sudo", "dpkg"]);
      assert.deepStrictEqual(privilegedCommand(["dpkg", "-i", "/tmp/a b.deb"], false, [dir]), {
        cmd: path.join(dir, "pkexec"),
        args: ["--disable-internal-agent", path.join(dir, "dpkg"), "-i", "/tmp/a b.deb"],
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("falls back to absolute sudo without pkexec", () =>
    Effect.gen(function* () {
      const { dir, path } = yield* makeSystemDir(["sudo", "apt-get"]);
      assert.deepStrictEqual(privilegedCommand(["apt-get", "install", "-f"], false, [dir]), {
        cmd: path.join(dir, "sudo"),
        args: ["--", path.join(dir, "apt-get"), "install", "-f"],
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("runs the program directly as root", () =>
    Effect.gen(function* () {
      const { dir, path } = yield* makeSystemDir(["pkexec", "dpkg"]);
      assert.deepStrictEqual(privilegedCommand(["dpkg", "-i", "/tmp/a.deb"], true, [dir]), {
        cmd: path.join(dir, "dpkg"),
        args: ["-i", "/tmp/a.deb"],
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses programs and elevators outside the system directories", () =>
    Effect.gen(function* () {
      const { dir } = yield* makeSystemDir(["dpkg"]);
      assert.throws(() => privilegedCommand(["apt"], false, [dir]), /apt was not found/);
      assert.throws(() => privilegedCommand(["dpkg"], false, [dir]), /Neither pkexec nor sudo/);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe.skipIf(isWindowsHost)("resolveSystemBinary", () => {
  it.effect("ignores paths, directories, and non-executable files", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { dir, path } = yield* makeSystemDir([]);
      yield* fileSystem.makeDirectory(path.join(dir, "pkexec"));
      yield* fileSystem.writeFileString(path.join(dir, "sudo"), "#!/bin/sh\n");
      yield* fileSystem.chmod(path.join(dir, "sudo"), 0o644);

      assert.isUndefined(resolveSystemBinary("pkexec", [dir]));
      assert.isUndefined(resolveSystemBinary("sudo", [dir]));
      assert.isUndefined(resolveSystemBinary(`../${path.basename(dir)}/sudo`, [dir]));
      assert.isUndefined(resolveSystemBinary("", [dir]));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
