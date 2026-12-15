import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { decodeFunctionData, type Address } from "viem";
import * as realContext from "../../../src/core/context";
import type { ContractBatchCall } from "../../../src/client/polkadotClient";
import { DOTNS_CONTENT_RESOLVER_ABI } from "../../../src/utils/constants";
import { runDotnsCli } from "../../_helpers/cliHelpers";

// A multisig approves the deployer by submitting this call itself, so the call must be the
// content resolver's setApprovalForAll, dry-run from the multisig, not from the CLI's signer.

const MULTISIG = "5CY8XqVqeAgsxtT23mxPW1NTuPWzFtbkV9tFty84WNfeDQhR";
const MULTISIG_POLKADOT_FORMAT = "1URgAkuVwxMQRTY1R1PeACcm1WdxC9tZeck4G7R4ThAPqsZ";
const MULTISIG_BAD_CHECKSUM = "5CY8XqVqeAgsxtT23mxPW1NTuPWzFtbkV9tFty84WNfeDQhS";
const OPERATOR = "0x6e89684FE529463176291628c4952abFD9A69Ed8" as Address;
const OWNER_EVM = "0xE2199E4d1FBbC92260cC611f16DcB9a1Ae863a3b" as Address;
const CALLER = "0x00000000000000000000000000000000000000ca" as Address;
const CONTENT_RESOLVER = "0x00000000000000000000000000000000000000dd" as Address;

const reads: { functionName: string; args: unknown[] }[] = [];

// Test files share one module registry, so later files get the context this file found.
const contextBefore = { ...realContext };
afterAll(() => {
  mock.module("../../../src/core/context", () => contextBefore);
});

mock.module("../../../src/core/context", () => ({
  ...contextBefore,
  read: async (
    _ctx: unknown,
    _address: string,
    _abi: unknown,
    functionName: string,
    args: unknown[],
  ) => {
    reads.push({ functionName, args });
    return true;
  },
  ownEvmAddress: async () => CALLER,
}));

// Imported after mock.module, so the module binds to the fake context.
const { buildRecordDelegateCall, getRecordDelegate } =
  await import("../../../src/commands/delegate");

function fakeContext() {
  const built: { call: ContractBatchCall; origin: string }[] = [];
  const ctx = {
    contracts: { DOTNS_CONTENT_RESOLVER: CONTENT_RESOLVER },
    opTimeoutMs: 10_000,
    clientWrapper: {
      buildContractCall: async (call: ContractBatchCall, origin: string) => {
        built.push({ call, origin });
        return { callData: "0xca11", estimatedFee: 7n };
      },
    },
  } as unknown as realContext.DotnsContext;
  return { ctx, built };
}

function decodeApproval(call: ContractBatchCall) {
  return decodeFunctionData({ abi: DOTNS_CONTENT_RESOLVER_ABI, data: call.encodedData });
}

beforeEach(() => {
  reads.length = 0;
});

describe("buildRecordDelegateCall", () => {
  test("builds the owner's approval of the operator on the content resolver", async () => {
    const { ctx, built } = fakeContext();

    const result = await buildRecordDelegateCall(ctx, MULTISIG, OPERATOR, true);

    expect(result).toEqual({
      owner: MULTISIG,
      operator: OPERATOR,
      approved: true,
      callData: "0xca11",
      estimatedFee: 7n,
    });
    expect(built).toHaveLength(1);
    expect(built[0]!.origin).toBe(MULTISIG);
    expect(built[0]!.call.contractAddress).toBe(CONTENT_RESOLVER);
    const decoded = decodeApproval(built[0]!.call);
    expect(decoded.functionName).toBe("setApprovalForAll");
    expect(decoded.args).toEqual([OPERATOR, true]);
  });

  test("builds a revoke when approved is false", async () => {
    const { ctx, built } = fakeContext();

    await buildRecordDelegateCall(ctx, MULTISIG, OPERATOR, false);

    expect(decodeApproval(built[0]!.call).args).toEqual([OPERATOR, false]);
  });

  test("accepts the owner in the Polkadot address format", async () => {
    const { ctx, built } = fakeContext();

    await buildRecordDelegateCall(ctx, MULTISIG_POLKADOT_FORMAT, OPERATOR, true);

    expect(built[0]!.origin).toBe(MULTISIG_POLKADOT_FORMAT);
  });

  test("rejects an owner that is not an SS58 address, before building anything", async () => {
    const { ctx, built } = fakeContext();

    for (const owner of ["paritytech.dot", MULTISIG_BAD_CHECKSUM, OWNER_EVM]) {
      await expect(buildRecordDelegateCall(ctx, owner, OPERATOR, true)).rejects.toThrow(
        "must be the SS58 address",
      );
    }
    expect(built).toHaveLength(0);
  });
});

describe("getRecordDelegate", () => {
  test("reads the approval of the given owner", async () => {
    const { ctx } = fakeContext();

    await getRecordDelegate(ctx, OPERATOR, OWNER_EVM);

    expect(reads).toEqual([{ functionName: "isApprovedForAll", args: [OWNER_EVM, OPERATOR] }]);
  });

  test("reads the approval of the caller without an owner", async () => {
    const { ctx } = fakeContext();

    await getRecordDelegate(ctx, OPERATOR);

    expect(reads).toEqual([{ functionName: "isApprovedForAll", args: [CALLER, OPERATOR] }]);
  });
});

describe("delegate records --dry-run", () => {
  test("rejects a dry run without the SS58 address of the submitting owner", async () => {
    for (const owner of [
      [],
      ["--owner", OPERATOR],
      ["--owner", "paritytech"],
      ["--owner", MULTISIG_BAD_CHECKSUM],
    ]) {
      const result = await runDotnsCli(["delegate", "records", OPERATOR, "--dry-run", ...owner]);

      expect(result.combinedOutput).toContain("pass its SS58 address with --owner");
    }
  });

  test("rejects --owner without --dry-run, since the signer is then the owner", async () => {
    const result = await runDotnsCli(["delegate", "records", OPERATOR, "--owner", MULTISIG]);

    expect(result.combinedOutput).toContain("--owner only works with --dry-run");
  });
});
