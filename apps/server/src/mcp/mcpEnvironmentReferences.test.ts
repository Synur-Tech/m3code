import { describe, expect, it } from "vite-plus/test";

import { providerEnvironmentLookup, referencedVariableNames } from "./mcpEnvironmentReferences.ts";

describe("referencedVariableNames", () => {
  it("names each variable once, in every reference form", () => {
    expect(
      referencedVariableNames(["Bearer ${TOKEN}", "${env:TEAM}", "${PATH_PART:-mcp}/${TOKEN}"]),
    ).toEqual(["TOKEN", "TEAM", "PATH_PART"]);
  });
});

describe("providerEnvironmentLookup", () => {
  const host = { GITHUB_TOKEN: "ghp-host", LINEAR_TEAM: "eng" };
  const shellProfile = { DOCKER_PASSWORD: "hunter2", LINEAR_TOKEN: "lin-shell" };

  it("withholds host secrets providers don't receive, from the host and the shell profile", () => {
    const lookup = providerEnvironmentLookup({ host, shellProfile }, { sanitize: true });
    expect(lookup("GITHUB_TOKEN")).toBeUndefined();
    expect(lookup("DOCKER_PASSWORD")).toBeUndefined();
    expect(lookup("LINEAR_TEAM")).toBe("eng");
    expect(lookup("LINEAR_TOKEN")).toBe("lin-shell");
  });

  it("reads every variable when sanitizing is off, the host before the shell profile", () => {
    const lookup = providerEnvironmentLookup(
      { host, shellProfile: { ...shellProfile, LINEAR_TEAM: "shell-team" } },
      { sanitize: false },
    );
    expect(lookup("GITHUB_TOKEN")).toBe("ghp-host");
    expect(lookup("DOCKER_PASSWORD")).toBe("hunter2");
    expect(lookup("LINEAR_TEAM")).toBe("eng");
  });
});
