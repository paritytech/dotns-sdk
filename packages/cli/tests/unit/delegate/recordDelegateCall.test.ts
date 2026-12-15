import { describe, expect, test } from "bun:test";
import { decodeFunctionData, type Address } from "viem";
import type { DotnsContext } from "../../../src/core/context";
import type { ContractBatchCall } from "../../../src/client/polkadotClient";
import { buildRecordDelegateCall } from "../../../src/commands/delegate";
import { DOTNS_CONTENT_RESOLVER_ABI } from "../../../src/utils/constants";
import { runDotnsCli } from "../../_helpers/cliHelpers";

// A multisig approves the deployer by submitting this call itself, so the call must be the
// content resolver's setApprovalForAll, dry-run from the multisig, not from the CLI's signer.

const MULTISIG = "5DjYJStmdZ2rcqXbXGX7TW85JsrW6uG4y9MUcLq2BoPMpRA7";
const OPERATOR = "0x6e89684FE529463176291628c4952abFD9A69Ed8" as Address;
const CONTENT_RESOLVER = "0x00000000000000000000000000000000000000dd" as Address;

function fakeContext() {
  const built: { call: ContractBatchCall; origin: string }[] = [];
  const ctx = {
    contracts: { DOTNS_CONTENT_RESOLVER: CONTENT_RESOLVER },
    clientWrapper: {
      buildContractCall: async (call: ContractBatchCall, origin: string) => {
        built.push({ call, origin });
        return { callData: "0xca11", estimatedFee: 7n };
      },
    },
  } as unknown as DotnsContext;
  return { ctx, built };
}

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
    const decoded = decodeFunctionData({
      abi: DOTNS_CONTENT_RESOLVER_ABI,
      data: built[0]!.call.encodedData,
    });
    expect(decoded.functionName).toBe("setApprovalForAll");
    expect(decoded.args).toEqual([OPERATOR, true]);
  });

  test("builds a revoke when approved is false", async () => {
    const { ctx, built } = fakeContext();

    await buildRecordDelegateCall(ctx, MULTISIG, OPERATOR, false);

    const decoded = decodeFunctionData({
      abi: DOTNS_CONTENT_RESOLVER_ABI,
      data: built[0]!.call.encodedData,
    });
    expect(decoded.args).toEqual([OPERATOR, false]);
  });
});

describe("delegate records --dry-run", () => {
  test("rejects a dry run without the SS58 address of the submitting owner", async () => {
    const missing = await runDotnsCli(["delegate", "records", OPERATOR, "--dry-run"]);
    const evmOwner = await runDotnsCli([
      "delegate",
      "records",
      OPERATOR,
      "--dry-run",
      "--owner",
      OPERATOR,
    ]);

    expect(missing.combinedOutput).toContain("pass its SS58 address with --owner");
    expect(evmOwner.combinedOutput).toContain("pass its SS58 address with --owner");
  });

  test("rejects --owner without --dry-run, since the signer is then the owner", async () => {
    const result = await runDotnsCli(["delegate", "records", OPERATOR, "--owner", MULTISIG]);

    expect(result.combinedOutput).toContain("--owner only works with --dry-run");
  });
});
