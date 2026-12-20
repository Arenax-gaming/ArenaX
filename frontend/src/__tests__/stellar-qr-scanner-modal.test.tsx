import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StellarQRScannerModal } from "@/components/stellar/StellarQRScannerModal";

describe("StellarQRScannerModal (#1670)", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
  });

  it("shows a friendly permission explanation with manual-entry fallback when camera access is denied", async () => {
    const denied = Object.assign(new Error("Permission denied"), {
      name: "NotAllowedError",
    });
    (navigator as unknown as { mediaDevices: unknown }).mediaDevices = {
      getUserMedia: jest.fn().mockRejectedValue(denied),
    };

    render(
      <StellarQRScannerModal open onClose={jest.fn()} onAddress={jest.fn()} />,
    );

    expect(await screen.findByText(/allow camera permission/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /enter address manually/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /try camera again/i }),
    ).toBeInTheDocument();
  });

  it("falls back to manual entry when the browser has no camera API", async () => {
    render(
      <StellarQRScannerModal open onClose={jest.fn()} onAddress={jest.fn()} />,
    );

    expect(
      await screen.findByText(/type the destination address manually/i),
    ).toBeInTheDocument();
  });

  it("stops the camera stream when the scanner closes", async () => {
    const track = { stop: jest.fn() };
    (navigator as unknown as { mediaDevices: unknown }).mediaDevices = {
      getUserMedia: jest.fn().mockResolvedValue({
        getTracks: () => [track],
      }),
    };

    const onClose = jest.fn();
    const { rerender } = render(
      <StellarQRScannerModal open onClose={onClose} onAddress={jest.fn()} />,
    );

    await waitFor(() =>
      expect(
        (navigator as unknown as { mediaDevices: { getUserMedia: unknown } })
          .mediaDevices.getUserMedia,
      ).toHaveBeenCalled(),
    );

    // Wait until the stream is attached and the scanner enters the scanning
    // phase, otherwise closing could race the getUserMedia resolution.
    await waitFor(() =>
      expect(screen.getByText(/scanning for qr code/i)).toBeInTheDocument(),
    );

    rerender(
      <StellarQRScannerModal
        open={false}
        onClose={onClose}
        onAddress={jest.fn()}
      />,
    );

    await waitFor(() => expect(track.stop).toHaveBeenCalled());
  });

  it("closes via the cancel button", async () => {
    const onClose = jest.fn();
    render(
      <StellarQRScannerModal open onClose={onClose} onAddress={jest.fn()} />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
