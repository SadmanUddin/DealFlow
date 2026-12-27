import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog";

describe("ConfirmDialog", () => {
  it("uses forwarded button refs to focus the initial action", () => {
    render(
      <ConfirmDialog
        confirmLabel="Confirm"
        description="Confirm this action."
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        title="Confirm action?"
      />,
    );

    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });
  it("contains keyboard focus, closes with Escape, and restores the trigger", async () => {
    const user = userEvent.setup();
    const cancel = vi.fn();
    const trigger = document.createElement("button");
    trigger.textContent = "Open";
    document.body.append(trigger);
    trigger.focus();
    const { unmount } = render(
      <ConfirmDialog
        title="Review terms"
        description="Review the amount before confirming"
        confirmLabel="Send offer"
        onCancel={cancel}
        onConfirm={vi.fn()}
      />,
    );
    expect(document.body.style.overflow).toBe("hidden");
    expect(trigger.inert).toBe(true);
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Send offer" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(cancel).toHaveBeenCalledOnce();
    unmount();
    expect(trigger).toHaveFocus();
    expect(trigger.inert).toBeFalsy();
    expect(document.body.style.overflow).toBe("");
    trigger.remove();
  });
});
