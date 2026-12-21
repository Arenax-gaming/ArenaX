import { fireEvent, render, screen } from "@testing-library/react";
import { WithdrawModal } from "@/components/wallet/WithdrawModal";
import { createEmptyBalances } from "@/lib/wallet/balances";

describe("Withdraw destination QR scanning (#1670)", () => {
  it("renders a QR scan trigger next to the destination address input", () => {
    const balances = createEmptyBalances();

    render(
      <WithdrawModal
        open
        balances={balances}
        isSubmitting={false}
        onClose={jest.fn()}
        onSubmit={jest.fn()}
      />,
    );

    expect(
      screen.getByRole("button", {
        name: /scan destination address qr code/i,
      }),
    ).toBeInTheDocument();
  });

  it("opens the camera scanner dialog from the QR button", async () => {
    const balances = createEmptyBalances();

    render(
      <WithdrawModal
        open
        balances={balances}
        isSubmitting={false}
        onClose={jest.fn()}
        onSubmit={jest.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: /scan destination address qr code/i,
      }),
    );

    expect(
      await screen.findByRole("dialog", { name: /scan stellar address/i }),
    ).toBeInTheDocument();
  });
});
