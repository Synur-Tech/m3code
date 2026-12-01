import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import {
  parseStoredMobileFontId,
  parseStoredMobileMonoFontId,
  resolveFontFamilyVariables,
  resolveMobileFontId,
  resolveMobileMonoFontId,
} from "./fontFamilies";

describe("fontFamilies", () => {
  it("defaults to the bundled Inter and JetBrains Mono", () => {
    expect(resolveMobileFontId(undefined)).toBe("inter");
    expect(resolveMobileMonoFontId(undefined)).toBe("jetbrains-mono");
    expect(resolveFontFamilyVariables("inter", "jetbrains-mono")).toEqual({
      "--font-sans": "Inter-Regular",
      "--font-medium": "Inter-Medium",
      "--font-bold": "Inter-Bold",
      "--font-display": "SairaCondensed-Light",
      "--font-display-medium": "SairaCondensed-Medium",
      "--font-mono": "JetBrainsMono-Regular",
      "--font-mono-bold": "JetBrainsMono-Bold",
    });
  });

  it("renders the system choices with the platform's own families", () => {
    expect(resolveFontFamilyVariables("system", "system")).toMatchObject({
      "--font-sans": "System",
      "--font-mono": "ui-monospace",
      "--font-mono-bold": "ui-monospace",
    });
  });

  it("migrates the unbundled DM Sans choice to Inter", () => {
    expect(parseStoredMobileFontId("dm-sans", undefined)).toBe("inter");
  });

  it("migrates the legacy monospace switch only when no font was picked", () => {
    expect(parseStoredMobileFontId(undefined, true)).toBe("monospace");
    expect(parseStoredMobileFontId(undefined, false)).toBeUndefined();
    expect(parseStoredMobileFontId("system", true)).toBe("system");
  });

  it("drops unknown stored ids", () => {
    expect(parseStoredMobileFontId("comic-sans", undefined)).toBeUndefined();
    expect(parseStoredMobileMonoFontId("comic-mono")).toBeUndefined();
    expect(parseStoredMobileMonoFontId("meslo")).toBe("meslo");
  });
});
