import { describe, expect, test } from "bun:test";
import type { PolkadotPeopleDispatchError } from "@polkadot-api/descriptors";
import { Binary } from "polkadot-api";
import { checkLiteRegistration } from "../../../src/cli/commands/litePerson";
import {
  readLitePersonState,
  readLiteRegistrationTerms,
  waitForLiteRingInclusion,
  type LiteRegistration,
  type LiteRegistrationTerms,
  type LiteRegistrationTransaction,
  type PeopleApi,
} from "../../../src/commands/litePerson";

const UNITS = 10_000_000_000n;
const ADDRESS = "13UVJyLnbVp9RBZYFwFGyDvVd1y27Tt8tkntv6Q7JVPhFsTB";
const TOKEN = { nativeTokenDecimals: 10, nativeTokenSymbol: "DOT" };
const NOT_SUBMITTED_NOTE = "The command did not submit a transaction.";

// A 75 DOT fee, a 0.0123 DOT transaction fee and a 0.1 DOT existential deposit.
function terms(overrides: Partial<LiteRegistrationTerms> = {}): LiteRegistrationTerms {
  return {
    dryRun: { ok: true, registrationFee: 75n * UNITS },
    balance: { free: 100n * UNITS, reserved: 0n, frozen: 0n },
    existentialDeposit: UNITS / 10n,
    transactionFee: 123_000_000n,
    ...overrides,
  };
}

function refusedWith(error: object) {
  const dryRun = { ok: false as const, error: error as PolkadotPeopleDispatchError };
  return checkLiteRegistration(ADDRESS, TOKEN, terms({ dryRun }));
}

function moduleError(pallet: string, name: string) {
  return { type: "Module", value: { type: pallet, value: { type: name } } };
}

describe("checkLiteRegistration", () => {
  test("confirms the fee the dry run transferred when the balance covers it", () => {
    expect(checkLiteRegistration(ADDRESS, TOKEN, terms())).toEqual({
      kind: "ready",
      registrationFee: 75n * UNITS,
    });
  });

  test("accepts a balance that exactly covers the fees and the existential deposit", () => {
    const free = 75n * UNITS + 123_000_000n + UNITS / 10n;
    const balance = { free, reserved: 0n, frozen: 0n };
    expect(checkLiteRegistration(ADDRESS, TOKEN, terms({ balance })).kind).toBe("ready");
  });

  test("rejects a balance that does not cover the fees and the existential deposit", () => {
    const balance = { free: 75n * UNITS, reserved: 0n, frozen: 0n };
    expect(checkLiteRegistration(ADDRESS, TOKEN, terms({ balance }))).toEqual({
      kind: "refused",
      reason:
        `${ADDRESS} has 75 DOT on the People chain, and registering costs 75.1123 DOT: the ` +
        "75 DOT registration fee, about 0.0123 DOT in transaction fees, and 0.1 DOT that must " +
        "remain for the account to stay alive. Send at least 0.1123 DOT more to it on the " +
        `People chain. ${NOT_SUBMITTED_NOTE}`,
    });
  });

  test("counts frozen funds above the existential deposit as the amount that must remain", () => {
    const balance = { free: 80n * UNITS, reserved: UNITS, frozen: 6n * UNITS };
    expect(checkLiteRegistration(ADDRESS, TOKEN, terms({ balance }))).toEqual({
      kind: "refused",
      reason:
        `${ADDRESS} has 80 DOT on the People chain, and registering costs 80.0123 DOT: the ` +
        "75 DOT registration fee, about 0.0123 DOT in transaction fees, and 5 DOT that must " +
        "remain for the account to stay alive. Send at least 0.0123 DOT more to it on the " +
        `People chain. ${NOT_SUBMITTED_NOTE}`,
    });
  });

  test("reports the exact shortfall when it is below the shown precision", () => {
    const free = 75n * UNITS + 123_000_000n + UNITS / 10n - 1n;
    const balance = { free, reserved: 0n, frozen: 0n };
    const check = checkLiteRegistration(ADDRESS, TOKEN, terms({ balance }));
    expect(check.kind === "refused" && check.reason).toContain(
      "Send at least 0.0000000001 DOT more to it on the People chain.",
    );
  });

  test.each([
    ["AlreadyRegistered", `${ADDRESS} already has devicehood.`],
    [
      "AccountInUse",
      `${ADDRESS} is set as the account of a devicehood alias, so it cannot register for devicehood. ` +
        "Register from another account.",
    ],
    ["KeyAlreadyInUse", "Another account registered the ring-VRF key of this recovery phrase."],
    [
      "TooManyLitePeople",
      "The People chain is at its cap on devicehood registrations and does not accept new ones.",
    ],
    [
      "PaidRegistrationLimitReached",
      "Paid devicehood registrations on the People chain are closed for now. Try again later.",
    ],
    [
      "InvalidProofOfOwnership",
      "The People chain rejects the proof of ownership of the ring-VRF key.",
    ],
  ])("explains PeopleLite.%s", (name, reason) => {
    expect(refusedWith(moduleError("PeopleLite", name))).toEqual({
      kind: "refused",
      reason: `${reason} ${NOT_SUBMITTED_NOTE}`,
    });
  });

  test("explains a balance error from the fee transfer with the spendable balance", () => {
    const balance = { free: 100n * UNITS, reserved: 0n, frozen: 30n * UNITS };
    const dryRun = {
      ok: false as const,
      error: { type: "Token", value: { type: "FundsUnavailable" } } as PolkadotPeopleDispatchError,
    };
    expect(checkLiteRegistration(ADDRESS, TOKEN, terms({ balance, dryRun }))).toEqual({
      kind: "refused",
      reason:
        `${ADDRESS} can spend 70 DOT on the People chain, which does not cover the registration ` +
        "fee (Token.FundsUnavailable). Send more to it on the People chain and run the command " +
        `again. ${NOT_SUBMITTED_NOTE}`,
    });
  });

  test("reports any other dispatch error by pallet and error", () => {
    expect(refusedWith(moduleError("PeopleLite", "LitePeopleCollectionNotCreated"))).toEqual({
      kind: "refused",
      reason: `The People chain rejects the registration with Module error: PeopleLite.LitePeopleCollectionNotCreated. ${NOT_SUBMITTED_NOTE}`,
    });
  });
});

describe("readLiteRegistrationTerms", () => {
  const POT = "lite-people-pot";
  const OTHER = "other-account";
  const registration = {
    decodedCall: {},
    getEstimatedFees: async () => 123_000_000n,
  } as unknown as LiteRegistrationTransaction;

  function chainWithDryRun(dryRun: unknown): PeopleApi {
    return {
      apis: { DryRunApi: { dry_run_call: async () => dryRun } },
      constants: {
        PeopleLite: { lite_people_pot_id: async () => POT },
        Balances: { ExistentialDeposit: async () => UNITS / 10n },
      },
      query: {
        System: {
          Account: {
            getValue: async () => ({ data: { free: 100n * UNITS, reserved: 0n, frozen: 0n } }),
          },
        },
      },
    } as unknown as PeopleApi;
  }

  function executedWithEvents(events: unknown[]) {
    return {
      success: true,
      value: { execution_result: { success: true, value: {} }, emitted_events: events },
    };
  }

  function transfer(from: string, to: string, amount: bigint) {
    return { type: "Balances", value: { type: "Transfer", value: { from, to, amount } } };
  }

  test("takes the registration fee from the transfer to the PeopleLite pot", async () => {
    const dryRun = executedWithEvents([
      transfer(ADDRESS, OTHER, UNITS),
      transfer(ADDRESS, POT, 75n * UNITS),
    ]);
    expect(await readLiteRegistrationTerms(chainWithDryRun(dryRun), ADDRESS, registration)).toEqual(
      terms(),
    );
  });

  test("rejects a successful dry run without a transfer to the PeopleLite pot", async () => {
    const dryRun = executedWithEvents([transfer(ADDRESS, OTHER, 75n * UNITS)]);
    await expect(
      readLiteRegistrationTerms(chainWithDryRun(dryRun), ADDRESS, registration),
    ).rejects.toThrow("without a fee transfer to the PeopleLite pot");
  });

  test("reports the dispatch error of a failed execution", async () => {
    const error = moduleError("PeopleLite", "AlreadyRegistered");
    const dryRun = {
      success: true,
      value: { execution_result: { success: false, value: { error } }, emitted_events: [] },
    };
    const result = await readLiteRegistrationTerms(chainWithDryRun(dryRun), ADDRESS, registration);
    expect(result.dryRun).toEqual({ ok: false, error: error as PolkadotPeopleDispatchError });
  });

  test("fails when the chain cannot dry-run the call", async () => {
    const dryRun = { success: false, value: { type: "Unimplemented" } };
    await expect(
      readLiteRegistrationTerms(chainWithDryRun(dryRun), ADDRESS, registration),
    ).rejects.toThrow("The People chain could not dry-run the registration: Unimplemented.");
  });
});

describe("readLitePersonState", () => {
  const memberKey = new Uint8Array(32).fill(1);
  const otherKey = new Uint8Array(32).fill(2);

  function chainWith(registeredKey: Uint8Array | undefined, isKeyInCollection: boolean) {
    return {
      query: {
        PeopleLite: {
          LitePeople: {
            getValue: async () =>
              registeredKey === undefined
                ? undefined
                : { ring_vrf_key: Binary.fromBytes(registeredKey) },
          },
        },
        Members: {
          Members: {
            getValue: async () => (isKeyInCollection ? { type: "Suspended" } : undefined),
          },
        },
      },
    } as unknown as PeopleApi;
  }

  test.each<[string, Uint8Array | undefined, boolean, LiteRegistration]>([
    ["an unregistered account with an unused key", undefined, false, { kind: "none" }],
    [
      "an unregistered account whose key another account registered",
      undefined,
      true,
      { kind: "key-used-by-other-account" },
    ],
    ["an account registered with this key", memberKey, true, { kind: "this-key" }],
    [
      "an account registered with another key",
      otherKey,
      false,
      { kind: "other-key", registeredKey: `0x${"02".repeat(32)}` },
    ],
  ])("classifies %s", async (_scenario, registeredKey, isKeyInCollection, expected) => {
    const state = await readLitePersonState(
      chainWith(registeredKey, isKeyInCollection),
      ADDRESS,
      memberKey,
    );
    expect(state.registration).toEqual(expected);
  });
});

describe("waitForLiteRingInclusion", () => {
  test("ends at its deadline when a membership read does not answer", async () => {
    const unansweredApi = {
      query: { Members: { Members: { getValue: () => new Promise(() => {}) } } },
    } as unknown as PeopleApi;
    const started = Date.now();
    await expect(
      waitForLiteRingInclusion(unansweredApi, new Uint8Array(32), { timeoutMs: 200 }),
    ).rejects.toThrow("Members.Members timed out");
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
