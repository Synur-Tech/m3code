import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import {
  createMobileThemeRuntimeOperations,
  type MobileThemeRuntimeState,
} from "./mobileThemeRuntime";

const initialState: MobileThemeRuntimeState = {
  baseFontSize: 16,
  fontId: "dm-sans",
  monoFontId: "system",
  useMonospaceFont: false,
  platformOS: "ios",
  themeAppearance: "light",
  themeMode: "system",
};

describe("mobileThemeRuntime", () => {
  it("lets system appearance changes flow through the root ScopedTheme only", () => {
    const operations = createMobileThemeRuntimeOperations(initialState, {
      ...initialState,
      themeAppearance: "dark",
    });

    expect(operations).toEqual([]);
  });

  it("updates Uniwind font family variables when useMonospaceFont toggles", () => {
    const enabled = createMobileThemeRuntimeOperations(initialState, {
      ...initialState,
      useMonospaceFont: true,
    });
    expect(enabled.length).toBeGreaterThan(0);
    const firstEnabled = enabled[0];
    expect(firstEnabled?.kind).toBe("update-text-variables");
    if (firstEnabled?.kind === "update-text-variables") {
      expect(firstEnabled.variables["--font-sans"]).toBe("ui-monospace");
      expect(firstEnabled.variables["--font-medium"]).toBe("ui-monospace");
      expect(firstEnabled.variables["--font-bold"]).toBe("ui-monospace");
    }

    const disabled = createMobileThemeRuntimeOperations(
      { ...initialState, useMonospaceFont: true },
      initialState,
    );
    const firstDisabled = disabled[0];
    expect(firstDisabled?.kind).toBe("update-text-variables");
    if (firstDisabled?.kind === "update-text-variables") {
      expect(firstDisabled.variables["--font-sans"]).toBe("Inter-Regular");
      expect(firstDisabled.variables["--font-medium"]).toBe("Inter-Medium");
      expect(firstDisabled.variables["--font-bold"]).toBe("Inter-Bold");
      expect(firstDisabled.variables["--font-display"]).toBe("SairaCondensed-Light");
      expect(firstDisabled.variables["--font-mono"]).toBe("JetBrainsMono-Regular");
    }
  });

  it("swaps the font family variables when the font changes", () => {
    const operations = createMobileThemeRuntimeOperations(initialState, {
      ...initialState,
      fontId: "system",
    });

    expect(operations[0]).toMatchObject({
      kind: "update-text-variables",
      variables: { "--font-sans": "System", "--font-medium": "System", "--font-bold": "System" },
    });
  });

  it("swaps the mono family variable when the mono font changes", () => {
    const operations = createMobileThemeRuntimeOperations(initialState, {
      ...initialState,
      monoFontId: "meslo",
    });

    expect(operations[0]).toMatchObject({
      kind: "update-text-variables",
      variables: { "--font-mono": "MesloLGS-NF-Regular" },
    });
  });
});
