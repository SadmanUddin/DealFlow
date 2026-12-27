type ReturnLocation = { pathname: string; search?: string; hash?: string };
const storageKey = "dealflow:auth-return";

export function returnLocation(state: unknown): ReturnLocation | undefined {
  const from = (state as { from?: ReturnLocation } | null)?.from;
  if (!from || typeof from.pathname !== "string") return;
  const path = from.pathname;
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\") ||
    [...path].some((character) => character.charCodeAt(0) <= 32) ||
    [
      "/login",
      "/register",
      "/verify-email",
      "/forgot-password",
      "/reset-password",
    ].includes(path)
  )
    return;
  return {
    pathname: path,
    search:
      typeof from.search === "string" && from.search.startsWith("?")
        ? from.search
        : "",
    hash:
      typeof from.hash === "string" && from.hash.startsWith("#")
        ? from.hash
        : "",
  };
}

export function rememberReturn(state: unknown) {
  const from = returnLocation(state);
  if (from) {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(from));
    } catch {
      /* The router state remains the fallback. */
    }
  }
}

export function readReturn(state: unknown): ReturnLocation | undefined {
  const direct = returnLocation(state);
  if (direct) return direct;
  try {
    return returnLocation({
      from: JSON.parse(sessionStorage.getItem(storageKey) ?? "null"),
    });
  } catch {
    return;
  }
}

export function consumeReturn(state: unknown) {
  const from = readReturn(state);
  try {
    sessionStorage.removeItem(storageKey);
  } catch {
    /* No persistent storage is required. */
  }
  return from
    ? `${from.pathname}${from.search ?? ""}${from.hash ?? ""}`
    : "/account";
}
