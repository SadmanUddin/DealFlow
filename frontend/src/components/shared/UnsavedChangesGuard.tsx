import { useContext } from "react";
import { UNSAFE_DataRouterContext, useBlocker } from "react-router";
import { ConfirmDialog } from "./ConfirmDialog";

export function UnsavedChangesGuard({ when }: { when: boolean }) {
  const router = useContext(UNSAFE_DataRouterContext);
  return router ? <NavigationGuard when={when} /> : null;
}

function NavigationGuard({ when }: { when: boolean }) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      when &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search),
  );
  return blocker.state === "blocked" ? (
    <ConfirmDialog
      title="Leave unsaved changes?"
      description="Your listing has changes that have not been saved. Leave this page and discard those changes, or cancel to continue editing."
      confirmLabel="Discard changes and leave"
      onCancel={() => blocker.reset()}
      onConfirm={() => blocker.proceed()}
    />
  ) : null;
}
