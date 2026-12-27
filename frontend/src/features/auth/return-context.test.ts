import { beforeEach, describe, expect, it } from "vitest";
import {
  consumeReturn,
  readReturn,
  rememberReturn,
  returnLocation,
} from "./return-context";
beforeEach(() => sessionStorage.clear());
describe("authentication return context", () => {
  it("preserves a listing through registration and verification without storing credentials", () => {
    rememberReturn({
      from: {
        pathname: "/listings/42",
        search: "?source=saved",
        hash: "#financials",
      },
    });
    expect(readReturn(null)?.pathname).toBe("/listings/42");
    expect(consumeReturn(null)).toBe("/listings/42?source=saved#financials");
    expect(readReturn(null)).toBeUndefined();
  });
  it.each([
    "https://example.com",
    "//example.com",
    "/\\example.com",
    "/login",
    "/verify-email",
    "javascript:alert(1)",
  ])("rejects unsafe or looping destination %s", (pathname) => {
    expect(returnLocation({ from: { pathname } })).toBeUndefined();
  });
  it("validates stored destinations as well as router state", () => {
    sessionStorage.setItem(
      "dealflow:auth-return",
      JSON.stringify({ pathname: "//example.com" }),
    );
    expect(consumeReturn(null)).toBe("/account");
  });
});
