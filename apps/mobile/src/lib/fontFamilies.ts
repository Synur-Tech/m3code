import { Platform } from "react-native";

export type MobileFontId = "inter" | "system" | "monospace";
export type MobileMonoFontId = "jetbrains-mono" | "system" | "meslo";

export interface MobileFontFamilies {
  readonly regular: string;
  readonly medium: string;
  readonly bold: string;
}

export interface MobileMonoFontFamilies {
  readonly regular: string;
  readonly bold: string;
}

const MOBILE_FONT_IDS: ReadonlyArray<MobileFontId> = ["inter", "system", "monospace"];
const MOBILE_MONO_FONT_IDS: ReadonlyArray<MobileMonoFontId> = ["jetbrains-mono", "system", "meslo"];

const SYSTEM_FAMILY = Platform.OS === "ios" ? "System" : "sans-serif";
const SYSTEM_MONO_FAMILY = Platform.OS === "ios" ? "ui-monospace" : "monospace";

// A system family has one name for every weight, so text picks its weight with fontWeight;
// MesloLGS NF does too (app.config.ts maps its weights). Keep bundled names aligned with app.config.ts.
export const MOBILE_FONT_FAMILIES: Readonly<Record<MobileFontId, MobileFontFamilies>> = {
  inter: { regular: "Inter-Regular", medium: "Inter-Medium", bold: "Inter-Bold" },
  system: { regular: SYSTEM_FAMILY, medium: SYSTEM_FAMILY, bold: SYSTEM_FAMILY },
  monospace: { regular: SYSTEM_MONO_FAMILY, medium: SYSTEM_MONO_FAMILY, bold: SYSTEM_MONO_FAMILY },
};

export const MOBILE_MONO_FONT_FAMILIES: Readonly<Record<MobileMonoFontId, MobileMonoFontFamilies>> =
  {
    "jetbrains-mono": { regular: "JetBrainsMono-Regular", bold: "JetBrainsMono-Bold" },
    system: { regular: SYSTEM_MONO_FAMILY, bold: SYSTEM_MONO_FAMILY },
    meslo: { regular: "MesloLGS-NF-Regular", bold: "MesloLGS-NF-Regular" },
  };

const DISPLAY_FONT_FAMILIES = {
  regular: "SairaCondensed-Light",
  medium: "SairaCondensed-Medium",
} as const;

export const DEFAULT_MOBILE_FONT_ID: MobileFontId = "inter";
export const DEFAULT_MOBILE_MONO_FONT_ID: MobileMonoFontId = "jetbrains-mono";

function isMobileFontId(value: unknown): value is MobileFontId {
  return MOBILE_FONT_IDS.some((id) => id === value);
}

function isMobileMonoFontId(value: unknown): value is MobileMonoFontId {
  return MOBILE_MONO_FONT_IDS.some((id) => id === value);
}

export function resolveMobileFontId(value: unknown): MobileFontId {
  return isMobileFontId(value) ? value : DEFAULT_MOBILE_FONT_ID;
}

export function resolveMobileMonoFontId(value: unknown): MobileMonoFontId {
  return isMobileMonoFontId(value) ? value : DEFAULT_MOBILE_MONO_FONT_ID;
}

/**
 * Reads a persisted font choice, carrying over the two earlier shapes: "dm-sans" (no longer
 * bundled; Inter replaced it) and the boolean "Use monospace font" switch the picker replaced.
 */
export function parseStoredMobileFontId(
  fontId: unknown,
  legacyUseMonospaceFont: unknown,
): MobileFontId | undefined {
  if (isMobileFontId(fontId)) return fontId;
  if (fontId === "dm-sans") return "inter";
  return legacyUseMonospaceFont === true ? "monospace" : undefined;
}

export function parseStoredMobileMonoFontId(monoFontId: unknown): MobileMonoFontId | undefined {
  return isMobileMonoFontId(monoFontId) ? monoFontId : undefined;
}

export function resolveFontFamilyVariables(
  fontId: MobileFontId,
  monoFontId: MobileMonoFontId,
): Record<string, string> {
  const families = MOBILE_FONT_FAMILIES[fontId];
  const monoFamilies = MOBILE_MONO_FONT_FAMILIES[monoFontId];
  return {
    "--font-sans": families.regular,
    "--font-medium": families.medium,
    "--font-bold": families.bold,
    "--font-display": DISPLAY_FONT_FAMILIES.regular,
    "--font-display-medium": DISPLAY_FONT_FAMILIES.medium,
    "--font-mono": monoFamilies.regular,
    "--font-mono-bold": monoFamilies.bold,
  };
}
