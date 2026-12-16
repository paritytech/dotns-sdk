import { describe, expect, test } from "bun:test";
import { ReviveClientWrapper, type PolkadotApiClient } from "../../../src/client/polkadotClient";

const ALICE = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY";
const REGISTRAR = "0x00000000000000000000000000000000000000bb";
const ESCROW = "0x00000000000000000000000000000000000000ee";
const FIXED_WEIGHT = { ref_time: 7n, proof_size: 8n };

type DryRunResult = { success: boolean; value: any };

function fakeWrapper(dryRun: DryRunResult, isOriginMapped = true) {
  const builtCalls: any[] = [];
  let batchedCalls: any[] = [];
  const signed: unknown[] = [];
  const dryRunOrigins: unknown[] = [];
  const client = {
    tx: {
      Revive: {
        call: (args: any) => {
          builtCalls.push(args);
          return {
            decodedCall: { type: "Revive", value: args },
            getEncodedData: async () => ({ asHex: () => "0xca11" }),
            getEstimatedFees: async () => 42n,
          };
        },
      },
      Utility: {
        batch_all: ({ calls }: { calls: any[] }) => {
          batchedCalls = calls;
          return { decodedCall: { type: "Utility", calls } };
        },
      },
    },
    apis: {
      DryRunApi: {
        dry_run_call: async (origin: unknown) => {
          dryRunOrigins.push(origin);
          return dryRun;
        },
      },
    },
  } as unknown as PolkadotApiClient;

  const wrapper = new ReviveClientWrapper(client);
  Object.assign(wrapper, {
    ensureAccountMapped: async () => {},
    readAccountMapping: async () => isOriginMapped,
    estimateGasForCall: async () => ({
      success: true,
      gasRequired: { referenceTime: 1n, proofSize: 2n },
      storageDeposit: 0n,
    }),
    submitExtrinsic: async (extrinsic: unknown) => {
      signed.push(extrinsic);
      return { txHash: "0xbatch", events: [] };
    },
  });
  return { wrapper, builtCalls, batched: () => batchedCalls, signed, dryRunOrigins };
}

const calls = [
  { contractAddress: REGISTRAR, encodedData: "0x01" },
  { contractAddress: ESCROW, encodedData: "0x02", weightLimit: FIXED_WEIGHT },
] as const;

describe("submitContractBatch", () => {
  test("signs one batch_all once the dry run succeeds", async () => {
    const fake = fakeWrapper({ success: true, value: { execution_result: { success: true } } });

    const hash = await fake.wrapper.submitContractBatch([...calls], ALICE, {} as never, () => {});

    expect(hash).toBe("0xbatch");
    expect(fake.signed).toHaveLength(1);
    expect(fake.batched()).toHaveLength(2);
    expect(fake.builtCalls[0].weight_limit).toEqual({ ref_time: 1n, proof_size: 2n });
    expect(fake.builtCalls[1].weight_limit).toEqual(FIXED_WEIGHT);
  });

  test("signs nothing when the batch would fail", async () => {
    const fake = fakeWrapper({
      success: true,
      value: { execution_result: { success: false, value: { error: "ContractReverted" } } },
    });

    await expect(
      fake.wrapper.submitContractBatch([...calls], ALICE, {} as never, () => {}),
    ).rejects.toThrow("Batch would fail");
    expect(fake.signed).toHaveLength(0);
  });

  test("signs nothing when the dry run itself fails", async () => {
    const fake = fakeWrapper({ success: false, value: "Unimplemented" });

    await expect(
      fake.wrapper.submitContractBatch([...calls], ALICE, {} as never, () => {}),
    ).rejects.toThrow("Batch dry run failed");
    expect(fake.signed).toHaveLength(0);
  });
});

describe("buildContractCall", () => {
  test("returns the call sized and dry-run from the account that submits it", async () => {
    const fake = fakeWrapper({ success: true, value: { execution_result: { success: true } } });

    const call = await fake.wrapper.buildContractCall(calls[0], ALICE);

    expect(call).toEqual({ callData: "0xca11", estimatedFee: 42n });
    expect(fake.builtCalls[0].weight_limit).toEqual({ ref_time: 1n, proof_size: 2n });
    expect(fake.dryRunOrigins).toEqual([
      { type: "system", value: { type: "Signed", value: ALICE } },
    ]);
  });

  test("rejects a call that would fail from that account", async () => {
    const fake = fakeWrapper({
      success: true,
      value: { execution_result: { success: false, value: { error: "ContractReverted" } } },
    });

    await expect(fake.wrapper.buildContractCall(calls[0], ALICE)).rejects.toThrow(
      "Call would fail",
    );
  });

  test("tells an unmapped origin to map itself, before sizing or dry-running the call", async () => {
    const fake = fakeWrapper(
      { success: true, value: { execution_result: { success: true } } },
      false,
    );

    await expect(fake.wrapper.buildContractCall(calls[0], ALICE)).rejects.toThrow(
      `${ALICE} is not mapped for contract calls on this chain. Fund it and submit Revive.map_account from it`,
    );
    expect(fake.builtCalls).toHaveLength(0);
    expect(fake.dryRunOrigins).toHaveLength(0);
  });
});
