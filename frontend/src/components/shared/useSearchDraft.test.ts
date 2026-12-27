import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useSearchDraft } from "./useSearchDraft";

it("restores the URL value after applying a draft and going back", () => {
  const { result, rerender } = renderHook(
    ({ value }) => useSearchDraft(value),
    { initialProps: { value: "original" } },
  );
  act(() => result.current[1]("new search"));
  expect(result.current[0]).toBe("new search");
  rerender({ value: "new search" });
  rerender({ value: "original" });
  expect(result.current[0]).toBe("original");
});
