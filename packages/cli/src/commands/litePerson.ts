import { setTimeout as sleep } from "node:timers/promises";
import { Binary, Enum, type PolkadotSigner, type SS58String, type TypedApi } from "polkadot-api";
import { toHex } from "polkadot-api/utils";
import type { PolkadotPeopleDispatchError, polkadotPeople } from "@polkadot-api/descriptors";
import {
  DRY_RUN_XCM_VERSION,
  OPERATION_TIMEOUT_MILLISECONDS,
  READ_TIMEOUT_MILLISECONDS,
} from "../utils/constants";
import { isSameSubstrateAccount } from "../client/polkadotClient";
import { formatDispatchError, withTimeout } from "../utils/formatting";
import { LITE_PEOPLE_COLLECTION, signRegistrationProof, type LitePersonKey } from "./litePersonKey";

/**
 * Typed access to a People chain. The types come from Polkadot People; polkadot-api checks each
 * call against the connected runtime, so the same API serves the People chain of every network.
 */
export type PeopleApi = TypedApi<typeof polkadotPeople>;

/** The account that registers, as the People chain identifies it. */
export type LiteRegistrant = {
  address: SS58String;
  publicKey: Uint8Array;
};

/** Whether the account is a Lite person, and with which key. */
export type LiteRegistration =
  | { kind: "none" }
  | { kind: "this-key" }
  | { kind: "other-key"; registeredKey: `0x${string}` }
  /** The account is not a Lite person, and another account registered this key. */
  | { kind: "key-used-by-other-account" };

/** Where the member key stands in the Lite people collection. */
export type LiteMembership =
  | { kind: "absent" }
  | { kind: "onboarding"; queuedAt: bigint; queuedKeys: number; groupSize: number }
  | { kind: "awaiting-root"; ringIndex: number; ringPosition: number }
  | { kind: "included"; ringIndex: number; ringPosition: number; revision: number }
  | { kind: "suspended" };

/** The account's Lite registration and its member key's place in the Lite rings. */
export type LitePersonState = {
  registration: LiteRegistration;
  membership: LiteMembership;
};

/** The chain's answer to a dry run of the registration from the registering account. */
export type LiteRegistrationDryRun =
  | { ok: true; registrationFee: bigint }
  | { ok: false; error: PolkadotPeopleDispatchError };

/** What the chain reports about a registration before anything is signed. */
export type LiteRegistrationTerms = {
  dryRun: LiteRegistrationDryRun;
  balance: { free: bigint; reserved: bigint; frozen: bigint };
  existentialDeposit: bigint;
  transactionFee: bigint;
};

/** The finalized `PeopleLite.register_with_fee` transaction. */
export type LiteRegistrationSubmission = {
  txHash: string;
  blockHash: string;
};

export type LiteRingWaitOptions = {
  timeoutMs: number;
  pollIntervalMs?: number;
  onUpdate?: (membership: LiteMembership) => void;
};

// The shortest time a ring-wait read gets before the deadline ends the wait.
const MINIMUM_READ_MILLISECONDS = 1_000;

const liteCollection = Binary.fromBytes(LITE_PEOPLE_COLLECTION);

function readWithLimit<T>(read: Promise<T>, label: string): Promise<T> {
  return withTimeout(read, READ_TIMEOUT_MILLISECONDS, label);
}

/** The network suffix the People chain scopes personhood with: `dot` on Polkadot. */
export async function readNetworkSuffix(api: PeopleApi): Promise<Uint8Array> {
  const suffix = (
    await readWithLimit(api.query.NetworkSuffix.NetworkSuffix.getValue(), "NetworkSuffix")
  ).asBytes();
  if (suffix.length === 0) {
    throw new Error(
      "The People chain does not declare a network suffix, so the devicehood key cannot be derived.",
    );
  }
  return suffix;
}

/** Reads where `memberKey` stands in the Lite rings; each read fails after `timeoutMs`. */
export async function readMembership(
  api: PeopleApi,
  memberKey: Uint8Array,
  timeoutMs: number = READ_TIMEOUT_MILLISECONDS,
): Promise<LiteMembership> {
  const status = await withTimeout(
    api.query.Members.Members.getValue(liteCollection, Binary.fromBytes(memberKey)),
    timeoutMs,
    "Members.Members",
  );
  if (status === undefined) return { kind: "absent" };
  switch (status.type) {
    case "Suspended":
      return { kind: "suspended" };
    case "Onboarding": {
      const [pages, groupSize] = await withTimeout(
        Promise.all([
          api.query.Members.OnboardingQueue.getEntries(liteCollection),
          api.query.Members.OnboardingSize.getValue(liteCollection),
        ]),
        timeoutMs,
        "Members.OnboardingQueue",
      );
      return {
        kind: "onboarding",
        queuedAt: status.value.queued_at,
        queuedKeys: pages.reduce((total, page) => total + page.value.length, 0),
        groupSize,
      };
    }
    case "Included": {
      const { ring_index: ringIndex, ring_position: ringPosition } = status.value;
      const [root, keys] = await withTimeout(
        Promise.all([
          api.query.Members.Root.getValue(liteCollection, ringIndex),
          api.query.Members.RingKeysStatus.getValue(liteCollection, ringIndex),
        ]),
        timeoutMs,
        "Members.Root",
      );
      // A ring's root covers its first `included` keys; later keys wait for the next build.
      if (root === undefined || keys.included <= ringPosition) {
        return { kind: "awaiting-root", ringIndex, ringPosition };
      }
      return { kind: "included", ringIndex, ringPosition, revision: root.revision };
    }
  }
}

/** Reads the account's Lite registration and where `memberKey` stands in the Lite rings. */
export async function readLitePersonState(
  api: PeopleApi,
  address: SS58String,
  memberKey: Uint8Array,
): Promise<LitePersonState> {
  const [litePersonRecord, membership] = await Promise.all([
    readWithLimit(api.query.PeopleLite.LitePeople.getValue(address), "PeopleLite.LitePeople"),
    readMembership(api, memberKey),
  ]);
  const registeredKey = litePersonRecord?.ring_vrf_key.asHex() as `0x${string}` | undefined;
  const registration: LiteRegistration =
    registeredKey === undefined
      ? membership.kind === "absent"
        ? { kind: "none" }
        : { kind: "key-used-by-other-account" }
      : registeredKey === toHex(memberKey)
        ? { kind: "this-key" }
        : { kind: "other-key", registeredKey };
  return { registration, membership };
}

export type LiteRegistrationTransaction = ReturnType<
  PeopleApi["tx"]["PeopleLite"]["register_with_fee"]
>;

/** The `PeopleLite.register_with_fee` transaction of `key`, with its signed proof of ownership. */
export async function buildLiteRegistration(
  api: PeopleApi,
  registrant: LiteRegistrant,
  key: LitePersonKey,
): Promise<LiteRegistrationTransaction> {
  const proof = await signRegistrationProof(key, registrant.publicKey);
  return api.tx.PeopleLite.register_with_fee({
    ring_vrf_key: Binary.fromBytes(key.memberKey),
    proof_of_ownership: Binary.fromBytes(proof),
    consumer_registration: undefined,
  });
}

/**
 * Dry-runs `registration` from the signed origin of `address`, and reads the balance, the
 * existential deposit and the estimated transaction fee. A successful dry run reports the
 * registration fee as its transfer from `address` to the Lite people pot.
 */
export async function readLiteRegistrationTerms(
  api: PeopleApi,
  address: SS58String,
  registration: LiteRegistrationTransaction,
): Promise<LiteRegistrationTerms> {
  const [dryRun, pot, account, existentialDeposit, transactionFee] = await Promise.all([
    readWithLimit(
      api.apis.DryRunApi.dry_run_call(
        Enum("system", Enum("Signed", address)),
        registration.decodedCall,
        DRY_RUN_XCM_VERSION,
      ),
      "DryRunApi.dry_run_call",
    ),
    readWithLimit(api.constants.PeopleLite.lite_people_pot_id(), "PeopleLite.lite_people_pot_id"),
    readWithLimit(api.query.System.Account.getValue(address), "System.Account"),
    readWithLimit(api.constants.Balances.ExistentialDeposit(), "Balances.ExistentialDeposit"),
    readWithLimit(registration.getEstimatedFees(address), "transaction fee estimate"),
  ]);
  if (!dryRun.success) {
    throw new Error(
      `The People chain could not dry-run the registration: ${formatDispatchError(dryRun.value)}.`,
    );
  }
  const execution = dryRun.value.execution_result;
  const balance = {
    free: account.data.free,
    reserved: account.data.reserved,
    frozen: account.data.frozen,
  };
  if (!execution.success) {
    return {
      dryRun: { ok: false, error: execution.value.error },
      balance,
      existentialDeposit,
      transactionFee,
    };
  }
  const feeTransfer = dryRun.value.emitted_events.find(
    (event) =>
      event.type === "Balances" &&
      event.value.type === "Transfer" &&
      isSameSubstrateAccount(event.value.value.from, address) &&
      isSameSubstrateAccount(event.value.value.to, pot),
  );
  if (feeTransfer?.type !== "Balances" || feeTransfer.value.type !== "Transfer") {
    throw new Error(
      "The dry run of the registration succeeded without a fee transfer to the PeopleLite pot, " +
        "so the registration fee is unknown.",
    );
  }
  return {
    dryRun: { ok: true, registrationFee: feeTransfer.value.value.amount },
    balance,
    existentialDeposit,
    transactionFee,
  };
}

/**
 * Signs and submits `registration`, which pays the non-refundable registration fee, and
 * resolves once it is finalized. Only a submission that runs out of time reports that it may
 * still be included; any other error surfaces as it is.
 */
export async function submitLiteRegistration(
  registration: LiteRegistrationTransaction,
  signer: PolkadotSigner,
): Promise<LiteRegistrationSubmission> {
  let timedOut = false;
  const result = await withTimeout(
    registration.signAndSubmit(signer),
    OPERATION_TIMEOUT_MILLISECONDS,
    "PeopleLite.register_with_fee",
    () => {
      timedOut = true;
    },
  ).catch((error: unknown) => {
    if (!timedOut) throw error;
    throw new Error(
      `PeopleLite.register_with_fee was not finalized within ` +
        `${OPERATION_TIMEOUT_MILLISECONDS / 1000} seconds. The transaction may still be ` +
        "included: run `dotns pop devicehood register` again or `dotns pop devicehood status` to see the " +
        "outcome.",
    );
  });
  if (!result.ok) {
    throw new Error(
      `PeopleLite.register_with_fee failed in block ${result.block.hash}: ` +
        `${formatDispatchError(result.dispatchError)}. The chain charged the transaction fee only.`,
    );
  }
  return { txHash: result.txHash, blockHash: result.block.hash };
}

/**
 * Polls the member key's place in the Lite rings until a built ring root covers it, the key is
 * suspended, or `timeoutMs` passes, and returns the last membership read. Each read is limited
 * to the time left before the deadline, and a read that runs out of time throws.
 */
export async function waitForLiteRingInclusion(
  api: PeopleApi,
  memberKey: Uint8Array,
  { timeoutMs, pollIntervalMs = 12_000, onUpdate }: LiteRingWaitOptions,
): Promise<LiteMembership> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const membership = await readMembership(
      api,
      memberKey,
      Math.min(READ_TIMEOUT_MILLISECONDS, deadline - Date.now()),
    );
    onUpdate?.(membership);
    if (membership.kind === "included" || membership.kind === "suspended") return membership;
    // Poll again only when a read still has time left after the pause.
    if (deadline - Date.now() < pollIntervalMs + MINIMUM_READ_MILLISECONDS) return membership;
    await sleep(pollIntervalMs);
  }
}
