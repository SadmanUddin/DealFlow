import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ModerationImage } from "./AdminModerationPage";
import type { AdminListing } from "./api";

const listing: AdminListing = {
  id: 12,
  sellerId: 2,
  title: "Moderation test business",
  description: "Synthetic moderation image test",
  industry: "Software",
  location: "Brussels",
  status: "pending",
  hasImage: true,
  moderationReason: null,
  moderatedBy: null,
  moderatedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("moderation image presentation", () => {
  it.each(["pending", "rejected", "suspended", "published", "sold"] as const)(
    "uses the authenticated moderation endpoint for %s listings",
    (status) => {
      render(<ModerationImage listing={{ ...listing, status }} />);
      expect(screen.getByRole("img")).toHaveAttribute(
        "src",
        expect.stringContaining("/api/admin/listings/12/image?v="),
      );
      expect(screen.getByRole("img")).toHaveAccessibleName(
        "Seller-provided photo for Moderation test business",
      );
    },
  );
  it.each(["draft", "archived"] as const)(
    "keeps %s photos outside the moderation preview",
    (status) => {
      render(<ModerationImage listing={{ ...listing, status }} />);
      expect(screen.queryByRole("img")).not.toBeInTheDocument();
      expect(screen.getByText(/outside the moderation queue/)).toBeVisible();
    },
  );
  it("offers an explicit retry after an image request fails", async () => {
    render(<ModerationImage listing={listing} />);
    fireEvent.error(screen.getByRole("img"));
    expect(screen.getByRole("status")).toHaveTextContent("could not be loaded");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("img")).toBeInTheDocument();
  });
});
