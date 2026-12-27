import { expect, it, vi } from "vitest";
import type { AdminListing } from "./api";
import { findModerationTarget } from "./moderation-target";
it("locates the reported listing beyond the first queue page", async () => {
  const target = { id: 201 } as AdminListing;
  const load = vi
    .fn()
    .mockResolvedValueOnce({
      listings: [{ id: 1 }],
      pagination: { totalPages: 3 },
    })
    .mockResolvedValueOnce({
      listings: [target],
      pagination: { totalPages: 3 },
    });
  expect(await findModerationTarget(201, load)).toBe(target);
  expect(load.mock.calls).toEqual([[1], [2]]);
});
it("returns a truthful missing state and stops cancelled lookups", async () => {
  const load = vi
    .fn()
    .mockResolvedValue({ listings: [], pagination: { totalPages: 0 } });
  expect(await findModerationTarget(201, load)).toBeNull();
  const controller = new AbortController();
  controller.abort();
  load.mockClear();
  await expect(
    findModerationTarget(201, load, controller.signal),
  ).rejects.toBeDefined();
  expect(load).not.toHaveBeenCalled();
});
