import { extractStellarAddress } from "@/lib/wallet/qrAddress";

const VALID = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const LOWER = VALID.toLowerCase();

describe("extractStellarAddress (#1670)", () => {
  it("accepts a plain Stellar public key", () => {
    expect(extractStellarAddress(VALID)).toBe(VALID);
  });

  it("normalizes a lowercase QR payload to the canonical uppercase address", () => {
    expect(extractStellarAddress(LOWER)).toBe(VALID);
  });

  it("extracts the destination from a Stellar payment URI", () => {
    const payload = `web+stellar:pay?destination=${LOWER}&amount=10&asset=XLM`;
    expect(extractStellarAddress(payload)).toBe(VALID);
  });

  it("extracts the address from a JSON envelope payload", () => {
    expect(extractStellarAddress(JSON.stringify({ address: VALID }))).toBe(VALID);
  });

  it("finds an address embedded in free-form QR text", () => {
    expect(extractStellarAddress(`Pay ${LOWER} on Stellar`)).toBe(VALID);
  });

  it("returns null for payloads without a valid Stellar address", () => {
    expect(extractStellarAddress("https://arena.example.com")).toBeNull();
    expect(extractStellarAddress("hello world")).toBeNull();
    expect(extractStellarAddress("")).toBeNull();
  });

  it("rejects near-miss addresses", () => {
    expect(extractStellarAddress(VALID.slice(0, 55))).toBeNull();
    expect(extractStellarAddress(VALID + "A")).toBeNull();
    // Secret key shape — never a valid destination public key.
    expect(extractStellarAddress("S" + VALID.slice(1))).toBeNull();
  });
});
