// @effect-diagnostics nodeBuiltinImport:off -- Resolves root helpers synchronously from fixed system directories.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const SYSTEM_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const SYSTEM_BINARY_DIRS = SYSTEM_PATH.split(":");

// Everything else (LD_*, NODE_*, BASH_ENV, SUDO_ASKPASS, DBUS_SYSTEM_BUS_ADDRESS, secrets) would let
// the user's environment choose what runs as root or leak into a root process.
export const PRIVILEGED_ENV_KEYS = [
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "LC_MESSAGES",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
] as const;

export function privilegedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const allowed: Record<string, string> = { PATH: SYSTEM_PATH };
  for (const key of PRIVILEGED_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined) allowed[key] = value;
  }
  return allowed;
}

const isExecutableFile = (path: string) => {
  try {
    NodeFS.accessSync(path, NodeFS.constants.X_OK);
    return NodeFS.statSync(path).isFile();
  } catch {
    return false;
  }
};

export function resolveSystemBinary(
  name: string,
  dirs: ReadonlyArray<string> = SYSTEM_BINARY_DIRS,
): string | undefined {
  if (name === "" || name.includes("/")) return undefined;
  return dirs.map((dir) => NodePath.join(dir, name)).find(isExecutableFile);
}

/** The argv that runs `commandWithArgs` as root through pkexec, else sudo, with no shell. */
export function privilegedCommand(
  commandWithArgs: ReadonlyArray<string>,
  isRunningAsRoot: boolean,
  dirs: ReadonlyArray<string> = SYSTEM_BINARY_DIRS,
): { readonly cmd: string; readonly args: ReadonlyArray<string> } {
  const [name = "", ...args] = commandWithArgs;
  const searched = dirs.join(", ");
  const program = resolveSystemBinary(name, dirs);
  if (program === undefined) throw new Error(`${name} was not found in ${searched}`);
  if (isRunningAsRoot) return { cmd: program, args };
  const pkexec = resolveSystemBinary("pkexec", dirs);
  if (pkexec !== undefined) {
    return { cmd: pkexec, args: ["--disable-internal-agent", program, ...args] };
  }
  const sudo = resolveSystemBinary("sudo", dirs);
  if (sudo === undefined) throw new Error(`Neither pkexec nor sudo was found in ${searched}`);
  return { cmd: sudo, args: ["--", program, ...args] };
}
