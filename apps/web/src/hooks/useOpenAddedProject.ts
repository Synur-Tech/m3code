import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { moveDraftToProject } from "../lib/moveDraftToProject";
import { waitForProject } from "../state/entities";
import { useNewThreadHandler } from "./useHandleNewThread";

const latestDraftProjectOpen = new Map<DraftId, symbol>();

function trackProjectOpen(draftId: DraftId | null, pathname: string) {
  const request = Symbol();
  if (draftId !== null) latestDraftProjectOpen.set(draftId, request);
  let draftProjectChanged = false;
  const assignment =
    draftId === null ? null : useComposerDraftStore.getState().getDraftSession(draftId);
  // A draft can move away and back before this project is ready.
  const unsubscribe =
    draftId === null
      ? undefined
      : useComposerDraftStore.subscribe((state) => {
          const draft = state.getDraftSession(draftId);
          draftProjectChanged ||=
            draft?.environmentId !== assignment?.environmentId ||
            draft?.projectId !== assignment?.projectId;
        });
  return {
    pathname,
    isCurrent: () =>
      !draftProjectChanged && (draftId === null || latestDraftProjectOpen.get(draftId) === request),
    [Symbol.dispose]: () => {
      unsubscribe?.();
      if (draftId !== null && latestDraftProjectOpen.get(draftId) === request) {
        latestDraftProjectOpen.delete(draftId);
      }
    },
  };
}

export type ProjectOpen = ReturnType<typeof trackProjectOpen>;

/**
 * Opens a project the user just added. When "Add project" was started from a draft's project
 * picker, a draft with content moves to the added project instead of a new draft opening there.
 */
export function useOpenAddedProject(draftId: DraftId | null) {
  const router = useRouter();
  const handleNewThread = useNewThreadHandler();

  const captureProjectOpen = () => trackProjectOpen(draftId, router.latestLocation.pathname);

  const moveDraftToAddedProject = async (
    project: EnvironmentProject,
    pathnameAtSubmit: string,
  ): Promise<boolean> => {
    if (draftId === null || !moveDraftToProject(draftId, project)) return false;
    if (router.latestLocation.pathname === pathnameAtSubmit) {
      await router.navigate({ to: "/draft/$draftId", params: { draftId } });
    }
    return true;
  };

  const openSyncedProject = async (
    projectRef: ScopedProjectRef,
    project: EnvironmentProject | null,
    projectOpen: ProjectOpen,
  ): Promise<void> => {
    if (!projectOpen.isCurrent()) return;
    if (project !== null && (await moveDraftToAddedProject(project, projectOpen.pathname))) return;
    if (router.latestLocation.pathname === projectOpen.pathname) {
      await handleNewThread(projectRef);
    }
  };

  const openAddedProject = async (
    projectRef: ScopedProjectRef,
    projectOpen: ProjectOpen,
  ): Promise<void> => {
    // A moved draft is keyed from the project record, so wait for it to reach this client.
    const project =
      draftId === null ? null : await waitForProject(projectRef, 3_000).catch(() => null);
    await openSyncedProject(projectRef, project, projectOpen);
  };

  return { captureProjectOpen, moveDraftToAddedProject, openSyncedProject, openAddedProject };
}
