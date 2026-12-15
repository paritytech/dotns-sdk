import { describe, expect, test } from "bun:test";
import {
  concatHex,
  encodeErrorResult,
  keccak256,
  namehash,
  stringToBytes,
  toBytes,
  type Hex,
} from "viem";
import {
  buildRevertError,
  decodeContractRevertError,
  deriveDomainNode,
  deriveDomainTokenId,
  isRevertFlag,
  runContractOperation,
  EMPTY_DATA_REVERT_HINT,
} from "../../../src/utils/contractInteractions";
import {
  DOTNS_REGISTRAR_ABI,
  DOTNS_REGISTRAR_CONTROLLER_ABI,
  DOTNS_REGISTRY_ABI,
  POP_RULES_ABI,
} from "../../../src/utils/constants";

function tldNodeOf(tldLabel: string): Hex {
  const root = ("0x" + "00".repeat(32)) as Hex;
  return keccak256(concatHex([root, keccak256(stringToBytes(tldLabel))]));
}

const DOT_NODE = tldNodeOf("dot");
const PASEO_NODE = tldNodeOf("paseo");

function under(parent: Hex, label: string): Hex {
  return keccak256(concatHex([parent, keccak256(toBytes(label))]));
}

describe("deriveDomainNode", () => {
  test("matches namehashUnder(tldNode, labelhash)", () => {
    const expected = keccak256(concatHex([PASEO_NODE, keccak256(toBytes("getsome"))]));
    expect(deriveDomainNode(PASEO_NODE, "getsome")).toBe(expected);
  });

  test("different TLDs yield different nodes for the same label", () => {
    expect(deriveDomainNode(DOT_NODE, "getsome")).not.toBe(deriveDomainNode(PASEO_NODE, "getsome"));
  });

  test("folds a subname per label from the TLD node", () => {
    const node = deriveDomainNode(PASEO_NODE, "groomsub.filipgroomcheck");
    expect(node).toBe(under(under(PASEO_NODE, "filipgroomcheck"), "groomsub"));
    // Vector from a registered subname on paseo-v2.
    expect(node).toBe("0xdf79c9e427a3f0e4d6adffd9c0dd9592c04c0b17e6a8ec011971e44406c18139");
  });

  test("agrees with viem's namehash of the fully qualified name", () => {
    expect(deriveDomainNode(PASEO_NODE, "groomsub.filipgroomcheck")).toBe(
      namehash("groomsub.filipgroomcheck.paseo"),
    );
    expect(deriveDomainNode(DOT_NODE, "a.b.alice")).toBe(namehash("a.b.alice.dot"));
  });

  test("folds a device name beneath its numeric container", () => {
    expect(deriveDomainNode(PASEO_NODE, "joseph.42")).toBe(
      under(under(PASEO_NODE, "42"), "joseph"),
    );
  });
});

describe("deriveDomainTokenId", () => {
  test("is uint256(node)", () => {
    expect(deriveDomainTokenId(PASEO_NODE, "getsome")).toBe(
      BigInt(deriveDomainNode(PASEO_NODE, "getsome")),
    );
  });

  test("known vector: getsome under .dot", () => {
    expect(deriveDomainTokenId(DOT_NODE, "getsome")).toBe(
      BigInt("0x775ecb7b608e730a716b1723d9bbbe1dd8557b96bd145e2bc3adda0e5e629f97"),
    );
  });
});

describe("isRevertFlag matches the EVM revert bit", () => {
  test.each([
    [0n, false],
    [1n, true],
    [2n, false],
    [3n, true],
  ])("flags=%p gives %p", (flags, expected) => {
    expect(isRevertFlag(flags)).toBe(expected);
  });
});

describe("buildRevertError", () => {
  test("empty data names both the unmapped-origin and stale-ABI causes", () => {
    const message = buildRevertError("0x", POP_RULES_ABI).message;
    expect(message).toContain("Contract reverted with empty data");
    expect(message).toContain(EMPTY_DATA_REVERT_HINT);
    expect(message).toContain("not mapped");
    expect(message).toContain("out of date");
  });

  test("known ABI selector decodes to the named error", () => {
    const data = encodeErrorResult({
      abi: POP_RULES_ABI,
      errorName: "OwnableUnauthorizedAccount",
      args: ["0x000000000000000000000000000000000000dead"],
    });

    expect(buildRevertError(data, POP_RULES_ABI).message).toContain("OwnableUnauthorizedAccount");
  });

  test("an error the v2.0.1 contracts added decodes", () => {
    const data = encodeErrorResult({
      abi: DOTNS_REGISTRAR_CONTROLLER_ABI,
      errorName: "NameGranted",
      args: ["alice"],
    });
    expect(buildRevertError(data, DOTNS_REGISTRAR_CONTROLLER_ABI).message).toBe(
      "Contract reverted: NameGranted(alice)",
    );
  });

  test("an error only 1.x contracts raise still decodes", () => {
    const data = encodeErrorResult({
      abi: [
        {
          type: "error",
          name: "TransferFeeRequired",
          inputs: [
            { name: "tokenId", type: "uint256" },
            { name: "to", type: "address" },
            { name: "requiredFee", type: "uint256" },
          ],
        },
      ],
      errorName: "TransferFeeRequired",
      args: [1n, "0x000000000000000000000000000000000000dEaD", 5n],
    });
    expect(buildRevertError(data, DOTNS_REGISTRAR_ABI).message).toBe(
      "Contract reverted: TransferFeeRequired(1, 0x000000000000000000000000000000000000dEaD, 5)",
    );
  });

  test("unknown selector falls back to raw hex", () => {
    const unknownData = "0xdeadbeef";
    expect(buildRevertError(unknownData, POP_RULES_ABI).message).toBe(
      `Contract reverted: ${unknownData}`,
    );
  });
});

describe("decodeContractRevertError", () => {
  test("empty data includes operation context", () => {
    const error = decodeContractRevertError("0x", POP_RULES_ABI, "Registration");
    expect(error.message).toContain("Registration reverted with empty data");
    expect(error.message).toContain(EMPTY_DATA_REVERT_HINT);
  });

  test("non-empty data decodes against the ABI", () => {
    const data = encodeErrorResult({
      abi: POP_RULES_ABI,
      errorName: "OwnableUnauthorizedAccount",
      args: ["0x000000000000000000000000000000000000dead"],
    });

    expect(decodeContractRevertError(data, POP_RULES_ABI, "Registration").message).toContain(
      "OwnableUnauthorizedAccount",
    );
  });
});

describe("runContractOperation", () => {
  test("turns a revert of the operation into the error the ABI defines", async () => {
    const data = encodeErrorResult({ abi: DOTNS_REGISTRY_ABI, errorName: "NotAuthorised" });

    await expect(
      runContractOperation(
        async () => {
          throw new Error(`Contract execution would revert: ${data}`);
        },
        DOTNS_REGISTRY_ABI,
        "Subname registration",
        10_000,
      ),
    ).rejects.toThrow("Contract reverted: NotAuthorised");
  });

  test("aborts the operation once it times out, so it signs nothing afterwards", async () => {
    let operationSignal: AbortSignal | undefined;

    await expect(
      runContractOperation(
        (signal) => {
          operationSignal = signal;
          return new Promise<never>(() => {});
        },
        DOTNS_REGISTRY_ABI,
        "Subname registration",
        1,
      ),
    ).rejects.toThrow("Subname registration timed out after 1ms");
    expect(operationSignal?.aborted).toBe(true);
  });
});
