import { Platform } from "react-native";

export type MobileFontId = "system" | "inter";
export type MobileMonoFontId = "system" | "jetbrains-mono" | "meslo";

export interface MobileFontFamilies {
  readonly regular: string;
  readonly medium: string;
  readonly bold: string;
}

const SYSTEM_FAMILY = Platform.OS === "ios" ? "System" : "sans-serif";
const SYSTEM_MONO_FAMILY = Platform.OS === "ios" ? "ui-monospace" : "monospace";

// A system family has one name for every weight, so text picks its weight with fontWeight;
// JetBrains Mono and MesloLGS NF do too (app.config.ts maps their weights). Keep bundled names
// aligned with app.config.ts and global.css (the Tech Moca display face stays static there).
export const MOBILE_FONT_FAMILIES: Readonly<Record<MobileFontId, MobileFontFamilies>> = {
  system: { regular: SYSTEM_FAMILY, medium: SYSTEM_FAMILY, bold: SYSTEM_FAMILY },
  inter: { regular: "Inter-Regular", medium: "Inter-Medium", bold: "Inter-Bold" },
};

export const MOBILE_MONO_FONT_FAMILIES: Readonly<Record<MobileMonoFontId, string>> = {
  system: SYSTEM_MONO_FAMILY,
  "jetbrains-mono": "JetBrainsMono-Regular",
  meslo: "MesloLGS-NF-Regular",
};

export const DEFAULT_MOBILE_FONT_ID: MobileFontId = "inter";
export const DEFAULT_MOBILE_MONO_FONT_ID: MobileMonoFontId = "jetbrains-mono";

export function resolveMobileFontId(value: unknown): MobileFontId {
  return value === "system" || value === "inter" ? value : DEFAULT_MOBILE_FONT_ID;
}

export function resolveMobileMonoFontId(value: unknown): MobileMonoFontId {
  return value === "system" || value === "jetbrains-mono" || value === "meslo"
    ? value
    : DEFAULT_MOBILE_MONO_FONT_ID;
}

export function resolveFontFamilies(
  fontId: MobileFontId,
  monoFontId: MobileMonoFontId,
  useMonospaceFont: boolean,
): MobileFontFamilies {
  if (!useMonospaceFont) return MOBILE_FONT_FAMILIES[fontId];
  const monoFamily = MOBILE_MONO_FONT_FAMILIES[monoFontId];
  return { regular: monoFamily, medium: monoFamily, bold: monoFamily };
}

export function resolveFontFamilyVariables(
  fontId: MobileFontId,
  monoFontId: MobileMonoFontId,
  useMonospaceFont: boolean,
): Record<string, string> {
  const families = resolveFontFamilies(fontId, monoFontId, useMonospaceFont);
  return {
    "--font-sans": families.regular,
    "--font-medium": families.medium,
    "--font-bold": families.bold,
    "--font-mono": MOBILE_MONO_FONT_FAMILIES[monoFontId],
  };
}
