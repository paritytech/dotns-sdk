import { describe, expect, test } from "bun:test";
import { checksumAddress } from "viem";
import { resolveTransferRecipient } from "../../../src/cli/transfer";
import {
  classifyTransferDestination,
  isValidTransferDestination,
} from "../../../src/cli/commands/register";

// Only the EVM-address and unrecognised-input branches are exercised here; the
// SS58 and domain-name branches resolve via the chain client and belong to
// integration coverage. Syntactically invalid input is rejected before the TLD
// is read, so a null context is never dereferenced.
const NO_CTX = null as never;

describe("resolveTransferRecipient", () => {
  test("returns a raw EVM address in checksummed form without touching the chain", async () => {
    const lower = "0x35cdb23ff7fc86e8dccd577ca309bfea9c978d20";
    await expect(resolveTransferRecipient(NO_CTX, lower)).resolves.toBe(checksumAddress(lower));
  });

  test("rejects input that is neither an EVM address, SS58 address, nor domain name", async () => {
    await expect(resolveTransferRecipient(NO_CTX, "not a name!!")).rejects.toThrow(
      "Unrecognised recipient",
    );
  });
});

describe("isValidTransferDestination", () => {
  // One account in the generic and the Polkadot formats.
  const GENERIC_FORMAT = "5CY8XqVqeAgsxtT23mxPW1NTuPWzFtbkV9tFty84WNfeDQhR";
  const POLKADOT_FORMAT = "1URgAkuVwxMQRTY1R1PeACcm1WdxC9tZeck4G7R4ThAPqsZ";

  test("accepts an SS58 address in the format of any network", () => {
    expect(classifyTransferDestination(GENERIC_FORMAT)).toBe("substrate");
    expect(classifyTransferDestination(POLKADOT_FORMAT)).toBe("substrate");
    expect(isValidTransferDestination(POLKADOT_FORMAT)).toBe(true);
  });

  test("treats a label that decodes as a short account index as a label", () => {
    expect(classifyTransferDestination("airdrop")).toBe("label");
    expect(isValidTransferDestination("airdrop")).toBe(true);
  });
});
