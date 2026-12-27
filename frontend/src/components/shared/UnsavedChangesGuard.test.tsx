import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Link, RouterProvider } from "react-router";
import { expect, it } from "vitest";
import { UnsavedChangesGuard } from "./UnsavedChangesGuard";
it("keeps dirty edits when cancelling and allows a deliberate discard", async () => {
  const user = userEvent.setup();
  const router = createMemoryRouter([
    {
      path: "/",
      element: (
        <>
          <UnsavedChangesGuard when />
          <h1>Listing editor</h1>
          <Link to="/listings">All listings</Link>
        </>
      ),
    },
    { path: "/listings", element: <h1>Your listings</h1> },
  ]);
  render(<RouterProvider router={router} />);
  await user.click(screen.getByRole("link", { name: "All listings" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "Cancel",
    }),
  );
  expect(
    screen.getByRole("heading", { name: "Listing editor" }),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("link", { name: "All listings" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "Discard changes and leave",
    }),
  );
  expect(
    await screen.findByRole("heading", { name: "Your listings" }),
  ).toBeInTheDocument();
});
