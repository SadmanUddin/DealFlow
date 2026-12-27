import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Link, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { RouteEffects } from "./RouteEffects";
describe("route accessibility and position", () => {
  it("announces the page error when a failed detail request has no page heading", () => {
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const router = createMemoryRouter(
      [
        {
          element: <RouteEffects />,
          children: [
            {
              path: "/buyer/deals/:id",
              element: (
                <main>
                  <section role="alert">
                    <h2>Acquisition unavailable</h2>
                    <p>This acquisition could not be loaded.</p>
                  </section>
                </main>
              ),
            },
          ],
        },
      ],
      { initialEntries: ["/buyer/deals/404"] },
    );
    render(<RouterProvider router={router} />);
    expect(document.title).toBe("Acquisition unavailable | DealFlow");
    expect(
      screen.getByRole("heading", { name: "Acquisition unavailable" }),
    ).toHaveFocus();
  });

  it("resets new pages, updates titles, focuses headings, and preserves focus on query changes", async () => {
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const user = userEvent.setup();
    const router = createMemoryRouter([
      {
        element: <RouteEffects />,
        children: [
          {
            path: "/",
            element: (
              <main>
                <h1>Marketplace</h1>
                <Link to="/buyers">Buy</Link>
              </main>
            ),
          },
          {
            path: "/buyers",
            element: (
              <main>
                <h1>Buyer process</h1>
                <label>
                  Search
                  <input />
                </label>
              </main>
            ),
          },
        ],
      },
    ]);
    render(<RouterProvider router={router} />);
    await user.click(screen.getByRole("link", { name: "Buy" }));
    expect(scroll).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
    expect(document.title).toBe("Buyer process | DealFlow");
    expect(
      screen.getByRole("heading", { name: "Buyer process" }),
    ).toHaveFocus();
    screen.getByLabelText("Search").focus();
    scroll.mockClear();
    await act(() => router.navigate("/buyers?q=retail"));
    expect(screen.getByLabelText("Search")).toHaveFocus();
    expect(scroll).not.toHaveBeenCalled();
  });
  it("waits for lazy section content before following a hash", async () => {
    const intoView = vi.fn();
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const router = createMemoryRouter(
      [
        {
          element: <RouteEffects />,
          children: [
            {
              path: "/",
              element: (
                <main>
                  <h1>Marketplace</h1>
                </main>
              ),
            },
          ],
        },
      ],
      { initialEntries: ["/#financials"] },
    );
    render(<RouterProvider router={router} />);
    const section = document.createElement("section");
    section.id = "financials";
    section.scrollIntoView = intoView;
    document.querySelector("main")!.append(section);
    await waitFor(() => expect(intoView).toHaveBeenCalled());
    expect(section).toHaveFocus();
  });
});
