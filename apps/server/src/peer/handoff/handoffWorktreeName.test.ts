import { describe, expect, it } from "@effect/vitest";

import { handoffWorktreeFallbackPath, handoffWorktreeName } from "./handoffWorktreeName.ts";

const HANDOFF_ID = "0123456789abcdef";

describe("handoffWorktreeName", () => {
  it("names the folder after the branch, one level deep", () => {
    expect(handoffWorktreeName("fix/login", HANDOFF_ID)).toBe("fix-login");
    expect(handoffWorktreeName("topic\u00a0", HANDOFF_ID)).toBe("topic");
  });

  it("never names a parent folder, the folder itself, or an option", () => {
    const branches = ["..", "../../etc", ".", "\u00a0.\u00a0", "-b", "\u00a0--force", "a\\..\\b"];
    for (const branch of branches) {
      const name = handoffWorktreeName(branch, HANDOFF_ID);
      expect(name, branch).not.toMatch(/^[.-]|[/\\]/);
      expect(name, branch).not.toBe("");
    }
    expect(handoffWorktreeName("../../etc", HANDOFF_ID)).toBe("etc");
    expect(handoffWorktreeName("\u00a0--force", HANDOFF_ID)).toBe("force");
  });

  it("falls back to the handoff when the branch leaves nothing usable", () => {
    expect(handoffWorktreeName(null, HANDOFF_ID)).toBe(`handoff-${HANDOFF_ID}`);
    expect(handoffWorktreeName("\u00a0.\u00a0", HANDOFF_ID)).toBe(`handoff-${HANDOFF_ID}`);
    expect(handoffWorktreeName("..", HANDOFF_ID)).toBe(`handoff-${HANDOFF_ID}`);
    expect(handoffWorktreeName(null, "../../x")).toBe("handoff-x");
  });
});

describe("handoffWorktreeFallbackPath", () => {
  it("stays a sibling of the preferred path whatever the handoff id holds", () => {
    expect(handoffWorktreeFallbackPath("/w/repo/fix-login", HANDOFF_ID)).toBe(
      "/w/repo/fix-login-01234567",
    );
    expect(handoffWorktreeFallbackPath("/w/repo/fix-login", "/../../x")).toBe(
      "/w/repo/fix-login-x",
    );
  });
});
