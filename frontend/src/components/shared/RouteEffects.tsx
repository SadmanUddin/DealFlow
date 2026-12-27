import { useLayoutEffect, useRef } from "react";
import { Outlet, useLocation, useNavigationType } from "react-router";

const routeNames: Record<string, string> = {
  "/": "Buy and sell businesses",
  "/marketplace": "Businesses for sale",
  "/marketplace/compare": "Compare businesses",
  "/buyers": "Buy a business",
  "/sellers": "Sell a business",
  "/account": "Account settings",
  "/login": "Sign in",
  "/register": "Create account",
  "/forgot-password": "Account recovery",
  "/reset-password": "Reset password",
  "/verify-email": "Verify email",
  "/unauthorized": "Access restricted",
  "/buyer": "Acquisition overview",
  "/seller": "Seller overview",
  "/admin": "Operations overview",
};

export function RouteEffects() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const previous = useRef<{
    key: string;
    pathname: string;
    hash: string;
  } | null>(null);
  const positions = useRef(new Map<string, number>());
  const scroll = useRef(0);

  useLayoutEffect(() => {
    const track = () => {
      scroll.current = window.scrollY;
    };
    const restoration = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    window.addEventListener("scroll", track, { passive: true });
    return () => {
      window.removeEventListener("scroll", track);
      window.history.scrollRestoration = restoration;
    };
  }, []);

  useLayoutEffect(() => {
    const last = previous.current;
    if (last) positions.current.set(last.key, scroll.current);
    previous.current = {
      key: location.key,
      pathname: location.pathname,
      hash: location.hash,
    };
    const pageChanged = !last || last.pathname !== location.pathname;
    const hashChanged = Boolean(
      location.hash && (pageChanged || last?.hash !== location.hash),
    );
    const fallback =
      routeNames[location.pathname] ??
      location.pathname
        .split("/")
        .filter(Boolean)
        .at(-1)
        ?.replaceAll("-", " ") ??
      "DealFlow";
    document.title = `${fallback.replace(/^./, (c) => c.toUpperCase())} | DealFlow`;
    if (pageChanged && !hashChanged) {
      const top =
        navigationType === "POP"
          ? (positions.current.get(location.key) ?? 0)
          : 0;
      window.scrollTo({ top, behavior: "instant" });
      scroll.current = top;
    }
    let focused = false;
    const update = () => {
      const heading =
        document.querySelector<HTMLElement>("main h1") ??
        document.querySelector<HTMLElement>('main [role="alert"] h2');
      if (heading?.textContent?.trim())
        document.title = `${heading.textContent.trim()} | DealFlow`;
      let hashId = location.hash.slice(1);
      try {
        hashId = decodeURIComponent(hashId);
      } catch {
        /* Treat malformed fragments as literal IDs. */
      }
      const target = hashChanged ? document.getElementById(hashId) : heading;
      if (target && !focused && (pageChanged || hashChanged)) {
        focused = true;
        target.setAttribute("tabindex", "-1");
        target.focus({ preventScroll: true });
        if (hashChanged)
          target.scrollIntoView({ behavior: "instant", block: "start" });
      }
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.getElementById("root") ?? document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [location.key, location.pathname, location.hash, navigationType]);

  return <Outlet />;
}
