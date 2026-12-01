import { AxiosError, type AxiosAdapter } from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import dockerfile from "../../../dockerfile?raw";
import { toApiError } from "@/lib/api-error";
import { apiClient } from "@/lib/api-client";
import {
  getPublishedListing,
  getPublicListings,
  parseMarketplaceFilters,
  serializeMarketplaceFilters,
} from "./marketplace-api";

const listing = {
  id: 4,
  title: "A public company",
  description: "A public listing description with enough context.",
  industry: "Services",
  location: "Antwerp",
  imageUrl: "/api/listings/4/image?v=1795281600000",
  askingPrice: "250000.00",
  annualRevenue: "410000.00",
  ebitda: null,
  currency: "EUR",
  publishedAt: "2026-10-01T10:00:00.000Z",
  createdAt: "2026-09-27T10:00:00.000Z",
  status: "published",
  sellerId: 999,
  sellerEmail: "private@example.test",
};

const page = {
  listings: [listing],
  pagination: { page: 1, limit: 12, total: 1, totalPages: 1 },
};

const originalAdapter = apiClient.defaults.adapter;

afterEach(() => {
  apiClient.defaults.adapter = originalAdapter;
});

describe("marketplace API boundary", () => {
  it("uses the same-origin proxy for listing requests with the Docker build default", async () => {
    const dockerApiBase = /^ARG VITE_API_BASE_URL=(.*)$/m.exec(dockerfile)?.[1];
    expect(dockerApiBase).toBeDefined();

    vi.stubEnv("VITE_API_BASE_URL", dockerApiBase);
    vi.resetModules();
    try {
      const { apiClient: dockerApiClient } = await import("@/lib/api-client");
      expect(dockerApiClient.getUri({ url: "/listings" })).toBe(
        "/api/listings",
      );

      const { listingImageSrc } = await import("./listing-image-url");
      expect(listingImageSrc(listing.imageUrl)).toBe(
        window.location.origin + listing.imageUrl,
      );
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("round-trips all supported financial range filters in the URL", () => {
    const filters = parseMarketplaceFilters(
      "?q=cafe&minPrice=100000&maxPrice=900000&minRevenue=250000&maxRevenue=1000000&minEbitda=50000&maxEbitda=200000&page=3&sort=price_asc",
    );
    expect(filters).toMatchObject({
      minPrice: "100000",
      maxPrice: "900000",
      minRevenue: "250000",
      maxRevenue: "1000000",
      minEbitda: "50000",
      maxEbitda: "200000",
      page: 3,
      sort: "price_asc",
    });
    expect(
      parseMarketplaceFilters(`?${serializeMarketplaceFilters(filters)}`),
    ).toMatchObject(filters);
  });
  it("calls the existing listing endpoint with supported filters and strips private fields", async () => {
    let requestUrl: string | undefined;
    let requestParams: unknown;
    apiClient.defaults.adapter = (async (config) => {
      requestUrl = config.url;
      requestParams = config.params;
      return {
        config,
        data: page,
        headers: {},
        status: 200,
        statusText: "OK",
      };
    }) as AxiosAdapter;

    const result = await getPublicListings({
      page: 2,
      limit: 12,
      industry: "Services",
      location: "Antwerp",
      sort: "price_asc",
    });

    expect(requestUrl).toBe("/listings");
    expect(requestParams).toMatchObject({
      page: 2,
      limit: 12,
      industry: "Services",
      location: "Antwerp",
      sort: "price_asc",
    });
    expect(requestParams).not.toHaveProperty("minPrice");
    expect(result.pagination).toEqual(page.pagination);
    expect(result.listings[0].imageUrl).toBe(listing.imageUrl);
    expect(result.listings[0]).not.toHaveProperty("sellerId");
    expect(result.listings[0]).not.toHaveProperty("sellerEmail");
    expect(result.listings[0].status).toBe("published");
    expect(result.listings[0]).not.toHaveProperty("closing_amount");
  });

  it("fetches a published detail by ID and keeps only the public response fields", async () => {
    apiClient.defaults.adapter = (async (config) => ({
      config,
      data: { listing },
      headers: {},
      status: 200,
      statusText: "OK",
    })) as AxiosAdapter;

    const result = await getPublishedListing(4);
    expect(result.id).toBe(4);
    expect(result).not.toHaveProperty("sellerId");
    expect(result).not.toHaveProperty("sellerEmail");
  });

  it("rejects malformed API data with a clear boundary error", async () => {
    apiClient.defaults.adapter = (async (config) => ({
      config,
      data: { listings: [{ id: "not-an-id" }], pagination: {} },
      headers: {},
      status: 200,
      statusText: "OK",
    })) as AxiosAdapter;

    await expect(
      getPublicListings({ page: 1, limit: 12, sort: "newest" }),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 502,
      code: "INVALID_API_RESPONSE",
    });
  });

  it("normalizes mocked backend errors without leaking request details", () => {
    const error = new AxiosError(
      "Request failed",
      "ERR_BAD_RESPONSE",
      undefined,
      undefined,
      {
        status: 503,
        statusText: "Unavailable",
        headers: {},
        config: { headers: {} } as never,
        data: {
          error: { code: "SERVICE_UNAVAILABLE", message: "Try again shortly" },
        },
      },
    );
    expect(toApiError(error)).toMatchObject({
      status: 503,
      code: "SERVICE_UNAVAILABLE",
      message: "Try again shortly",
    });
  });
});
