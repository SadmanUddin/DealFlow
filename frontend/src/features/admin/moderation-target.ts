import type { AdminListing } from "./api";
type ListingPage = {
  listings: AdminListing[];
  pagination: { totalPages: number };
};

export async function findModerationTarget(
  id: number,
  load: (page: number) => Promise<ListingPage>,
  signal?: AbortSignal,
) {
  let page = 1;
  while (true) {
    signal?.throwIfAborted();
    const result = await load(page);
    signal?.throwIfAborted();
    const listing = result.listings.find((item) => item.id === id);
    if (listing || page >= result.pagination.totalPages) return listing ?? null;
    page++;
  }
}
