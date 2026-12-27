import { useSyncExternalStore } from "react";
const subscribe = (notify: () => void) => {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
};
export function useDesktopLayout() {
  return useSyncExternalStore(
    subscribe,
    () => window.innerWidth >= 768,
    () => false,
  );
}
