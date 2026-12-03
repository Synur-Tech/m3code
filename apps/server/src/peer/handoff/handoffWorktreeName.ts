const PATH_BREAKING_CHARACTERS = /[/\\:\p{Cc}]/gu;
const LEADING_DOTS_AND_DASHES = /^[.-]+/;

/**
 * One folder name from text another machine sent. Thread worktree paths are stored trimmed, so it
 * keeps no edge whitespace, and it can neither name a parent folder nor start like an option.
 */
const toFolderName = (text: string) =>
  text.replace(PATH_BREAKING_CHARACTERS, "-").trim().replace(LEADING_DOTS_AND_DASHES, "").trim();

/** The handed-off worktree's folder: its branch's name when usable, else the handoff's. */
export const handoffWorktreeName = (branch: string | null, handoffId: string): string => {
  const fromBranch = toFolderName(branch ?? "");
  return fromBranch === "" ? `handoff-${toFolderName(handoffId)}` : fromBranch;
};

/** The worktree path to use when `preferredPath` is taken, told apart by the handoff. */
export const handoffWorktreeFallbackPath = (preferredPath: string, handoffId: string): string =>
  `${preferredPath}-${toFolderName(handoffId).slice(0, 8)}`;
