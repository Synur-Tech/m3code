import { Platform } from "react-native";

export const FONT_FAMILIES = {
  regular: "Inter-Regular",
  medium: "Inter-Medium",
  bold: "Inter-Bold",
  display: "SairaCondensed-Light",
  displayMedium: "SairaCondensed-Medium",
  mono: "JetBrainsMono-Regular",
  monoBold: "JetBrainsMono-Bold",
} as const;

export interface ResolvedFontFamilies {
  readonly regular: string;
  readonly medium: string;
  readonly bold: string;
  readonly display: string;
  readonly displayMedium: string;
  readonly mono: string;
  readonly monoBold: string;
}

export type MobileFontId = "system" | "dm-sans";
export type MobileMonoFontId = "system" | "meslo";

export interface MobileFontFamilies {
  readonly regular: string;
  readonly medium: string;
  readonly bold: string;
}

const SYSTEM_FAMILY = Platform.OS === "ios" ? "System" : "sans-serif";

// A system family has one name for every weight, so text picks its weight with fontWeight;
// MesloLGS NF does too (app.config.ts maps its weights). Keep bundled names aligned with app.config.ts.
// Tech Moca replaces DM Sans with Inter as the bundled UI typeface while preserving the preference key.
export const MOBILE_FONT_FAMILIES: Readonly<Record<MobileFontId, MobileFontFamilies>> = {
  system: { regular: SYSTEM_FAMILY, medium: SYSTEM_FAMILY, bold: SYSTEM_FAMILY },
  "dm-sans": {
    regular: FONT_FAMILIES.regular,
    medium: FONT_FAMILIES.medium,
    bold: FONT_FAMILIES.bold,
  },
};

export const MOBILE_MONO_FONT_FAMILIES: Readonly<Record<MobileMonoFontId, string>> = {
  system: FONT_FAMILIES.mono,
  meslo: "MesloLGS-NF-Regular",
};

export const DEFAULT_MOBILE_FONT_ID: MobileFontId = "dm-sans";
export const DEFAULT_MOBILE_MONO_FONT_ID: MobileMonoFontId = "system";

export function resolveMobileFontId(value: unknown): MobileFontId {
  return value === "system" || value === "dm-sans" ? value : DEFAULT_MOBILE_FONT_ID;
}

export function resolveMobileMonoFontId(value: unknown): MobileMonoFontId {
  return value === "system" || value === "meslo" ? value : DEFAULT_MOBILE_MONO_FONT_ID;
}

export function resolveFontFamilies(
  useMonospaceFont: boolean,
  platformOS?: string,
): ResolvedFontFamilies {
  if (!useMonospaceFont) return FONT_FAMILIES;
  if (platformOS === "ios") {
    return {
      ...FONT_FAMILIES,
      regular: "Menlo",
      medium: "Menlo",
      bold: "Menlo-Bold",
    };
  }
  return {
    ...FONT_FAMILIES,
    regular: "monospace",
    medium: "monospace",
    bold: "monospace",
  };
}

export function resolveFontFamilyVariables(
  fontId: MobileFontId,
  monoFontId: MobileMonoFontId,
  useMonospaceFont = false,
  platformOS: string = Platform.OS,
): Record<string, string> {
  const families = MOBILE_FONT_FAMILIES[fontId];
  const mono = platformOS === "ios" ? "ui-monospace" : "monospace";
  return {
    "--font-sans": useMonospaceFont ? mono : families.regular,
    "--font-medium": useMonospaceFont ? mono : families.medium,
    "--font-bold": useMonospaceFont ? mono : families.bold,
    "--font-display": FONT_FAMILIES.display,
    "--font-display-medium": FONT_FAMILIES.displayMedium,
    "--font-mono": MOBILE_MONO_FONT_FAMILIES[monoFontId],
    "--font-mono-bold": FONT_FAMILIES.monoBold,
  };
}
