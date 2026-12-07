import { beforeEach, describe, expect, mock, test } from "bun:test";
import { zeroAddress, type Address } from "viem";
import * as realContext from "../../../src/core/context";

// These tests pin the pre-checks: every refusal is inspectName reading the same fact the
// contract's own `require` checks, before any write is submitted.

const TLD_NODE = "0x1111111111111111111111111111111111111111111111111111111111111111";
const HOLDER = "0x1111111111111111111111111111111111111111" as Address;
const STRANGER = "0x2222222222222222222222222222222222222222" as Address;
const ESCROW = "0x00000000000000000000000000000000000000ee" as Address;

type Position = {
  recipient: Address;
  asset: Address;
  amount: bigint;
  withdrawAvailableAt: bigint;
  redeemableUntil: bigint;
  released: boolean;
  claimed: boolean;
};

const EMPTY_POSITION: Position = {
  recipient: zeroAddress,
  asset: zeroAddress,
  amount: 0n,
  withdrawAvailableAt: 0n,
  redeemableUntil: 0n,
  released: false,
  claimed: false,
};

// Chain state each test arranges before calling in.
let registered = true;
let owner: Address = HOLDER;
let hasToken = true;
let soulbound: boolean | Error = false;
let position: Position = EMPTY_POSITION;
let available = true;
let protocolVersion = "1.1.0";
let transferFee = 0n;
let whitelist: Address = "0x00000000000000000000000000000000000000ab";
let grantee: Address = zeroAddress;
const reads: string[] = [];
const writes: { functionName: string; args: unknown[]; value?: bigint }[] = [];

function fakeRead(_ctx: unknown, _address: string, _abi: unknown, functionName: string): unknown {
  reads.push(functionName);
  if (functionName === "protocolVersion") return protocolVersion;
  if (functionName === "protocolRegistry") return "0x00000000000000000000000000000000000000ff";
  if (functionName === "tldNode") return TLD_NODE;
  if (functionName === "tld") return ".paseo";
  if (functionName === "recordExists") return registered;
  if (functionName === "exists") return hasToken;
  if (functionName === "isSoulbound") {
    if (soulbound instanceof Error) throw soulbound;
    return soulbound;
  }
  if (functionName === "getReleasePosition") return position;
  if (functionName === "available") return available;
  if (functionName === "ownerOf") return owner;
  if (functionName === "quoteTransferFee") return transferFee;
  if (functionName === "get") return whitelist;
  if (functionName === "granteeOf") return grantee;
  throw new Error(`unexpected read: ${functionName}`);
}

function fakeWrite(
  _ctx: unknown,
  _address: string,
  value: bigint,
  _abi: unknown,
  functionName: string,
  args: unknown[],
): string {
  writes.push({ functionName, args, value });
  return `0xtx-${functionName}`;
}

const batches: string[][] = [];

function fakeWriteBatch(_ctx: unknown, calls: { functionName: string; args: unknown[] }[]): string {
  batches.push(calls.map((call) => call.functionName));
  for (const call of calls) writes.push({ functionName: call.functionName, args: call.args });
  return "0xtx-batch";
}

mock.module("../../../src/core/context", () => ({
  ...realContext,
  read: fakeRead,
  write: fakeWrite,
  writeBatch: fakeWriteBatch,
}));

const { clearTldInfoCache } = await import("../../../src/core/naming");
const { releaseName } = await import("../../../src/commands/escrow");
const { quoteTransferFee, transferName } = await import("../../../src/cli/transfer");
const { ensureDomainNotRegistered, ensureNotGranted, NameGrantedError, registerName } =
  await import("../../../src/commands/register");

const ctx = {
  clientWrapper: { resolveOwnEvmAddress: async () => HOLDER },
  origin: "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY",
  nativeTokenDecimals: 10,
  contracts: {
    DOTNS_REGISTRAR_CONTROLLER: "0x00000000000000000000000000000000000000aa",
    DOTNS_REGISTRAR: "0x00000000000000000000000000000000000000bb",
    DOTNS_REGISTRY: "0x00000000000000000000000000000000000000cc",
    DOTNS_NAME_ESCROW: ESCROW,
  },
} as unknown as realContext.DotnsContext;

const now = () => BigInt(Math.floor(Date.now() / 1000));

function heldPosition(overrides: Partial<Position> = {}): Position {
  return { ...EMPTY_POSITION, recipient: HOLDER, amount: 5n, ...overrides };
}

beforeEach(() => {
  registered = true;
  owner = HOLDER;
  hasToken = true;
  soulbound = false;
  position = EMPTY_POSITION;
  available = true;
  protocolVersion = "1.1.0";
  transferFee = 0n;
  whitelist = "0x00000000000000000000000000000000000000ab";
  grantee = zeroAddress;
  reads.length = 0;
  writes.length = 0;
  batches.length = 0;
  clearTldInfoCache();
});

describe("releaseName refuses before the approve", () => {
  test("a name that is not registered", async () => {
    registered = false;
    hasToken = false;
    await expect(releaseName(ctx, "alice")).rejects.toThrow("is not registered");
    expect(writes).toEqual([]);
  });

  test("a subname or device name, which has no registrar token", async () => {
    hasToken = false;
    await expect(releaseName(ctx, "alice")).rejects.toThrow("no token to release");
    expect(writes).toEqual([]);
  });

  test("a soulbound personhood name", async () => {
    soulbound = true;
    await expect(releaseName(ctx, "alice")).rejects.toThrow("soulbound");
    expect(writes).toEqual([]);
  });

  test("a failed soulbound read, which aborts the release", async () => {
    soulbound = new Error("RPC timeout");
    await expect(releaseName(ctx, "alice")).rejects.toThrow("RPC timeout");
    expect(writes).toEqual([]);
  });

  test("a name with no escrow position", async () => {
    await expect(releaseName(ctx, "alice")).rejects.toThrow("no escrow position");
    expect(writes).toEqual([]);
  });

  test("a name already released, saying until when the holder may redeem", async () => {
    position = heldPosition({ released: true, redeemableUntil: now() + 3_600n });
    await expect(releaseName(ctx, "alice")).rejects.toThrow(
      /already released; redeemable by the previous holder until/,
    );
    expect(writes).toEqual([]);
  });

  test("a released name whose deposit was withdrawn, saying nobody can redeem it", async () => {
    position = heldPosition({ released: true, claimed: true, redeemableUntil: now() + 3_600n });
    const refusal = releaseName(ctx, "alice");
    await expect(refusal).rejects.toThrow("deposit was withdrawn, so nobody can redeem it");
    await expect(refusal).rejects.not.toThrow("redeemable by the previous holder");
    expect(writes).toEqual([]);
  });

  test("a name owned by another account", async () => {
    owner = STRANGER;
    position = heldPosition({ recipient: STRANGER });
    await expect(releaseName(ctx, "alice")).rejects.toThrow(`owned by ${STRANGER}`);
    expect(writes).toEqual([]);
  });

  test("otherwise approves the escrow and releases in one batch", async () => {
    position = heldPosition();
    const result = await releaseName(ctx, "alice.paseo");
    expect(batches).toEqual([["approve", "release"]]);
    expect(result.txHash).toBe("0xtx-batch");
    expect(writes[0]!.args).toEqual([ESCROW, result.tokenId]);
    expect(writes[1]!.args).toEqual([result.tokenId]);
  });
});

describe("transferName refuses before the write", () => {
  test("a subname or device name, which has no registrar token", async () => {
    hasToken = false;
    await expect(transferName(ctx, "alice", STRANGER)).rejects.toThrow("no token to transfer");
    expect(writes).toEqual([]);
  });

  test("a soulbound personhood name", async () => {
    soulbound = true;
    await expect(transferName(ctx, "alice", STRANGER)).rejects.toThrow("soulbound");
    expect(writes).toEqual([]);
  });

  test("a name owned by another account", async () => {
    owner = STRANGER;
    await expect(transferName(ctx, "alice", HOLDER)).rejects.toThrow(`owned by ${STRANGER}`);
    expect(writes).toEqual([]);
  });

  test("otherwise submits the transfer", async () => {
    const result = await transferName(ctx, "alice", STRANGER);
    expect(result.name).toBe("alice.paseo");
    expect(writes.map((w) => w.functionName)).toEqual(["transferFrom"]);
  });

  test("before v2.0.1, pays the quoted transfer fee", async () => {
    transferFee = 20_000_000_000_000_000n;
    const result = await transferName(ctx, "alice", STRANGER);
    expect(result.feeWei).toBe(transferFee);
    expect(writes[0]?.value).toBe(200_000_000n);
  });

  test("from v2.0.1, quotes no fee for a transferable name", async () => {
    protocolVersion = "2.0.1";
    expect(await quoteTransferFee(ctx, "alice", STRANGER)).toBe(0n);
  });

  test("from v2.0.1, refuses to quote a soulbound name or the zero address", async () => {
    protocolVersion = "2.0.1";
    await expect(quoteTransferFee(ctx, "alice", zeroAddress)).rejects.toThrow("zero address");
    soulbound = true;
    await expect(quoteTransferFee(ctx, "alice", STRANGER)).rejects.toThrow();
  });

  test("from v2.0.1, transfers without a fee or a fee quote", async () => {
    protocolVersion = "2.0.1";
    transferFee = 20_000_000_000_000_000n;
    const result = await transferName(ctx, "alice", STRANGER);
    expect(result.feeWei).toBe(0n);
    expect(writes[0]?.value).toBe(0n);
    expect(reads).not.toContain("quoteTransferFee");
  });
});

describe("ensureDomainNotRegistered", () => {
  test("explains a name inside its redeem window and when registration opens", async () => {
    available = false;
    position = heldPosition({ released: true, redeemableUntil: now() + 3_600n });
    await expect(ensureDomainNotRegistered(ctx, "alice")).rejects.toThrow(
      "reserved for its previous holder until",
    );
  });

  test("says only when registration opens once the deposit was withdrawn", async () => {
    available = false;
    position = heldPosition({ released: true, claimed: true, redeemableUntil: now() + 3_600n });
    const refusal = ensureDomainNotRegistered(ctx, "alice");
    await expect(refusal).rejects.toThrow("deposit withdrawn; registration opens at");
    await expect(refusal).rejects.not.toThrow("reserved for its previous holder");
  });

  test("does not mention a redeem window for a held, unreleased name", async () => {
    available = false;
    position = heldPosition();
    await expect(ensureDomainNotRegistered(ctx, "alice")).rejects.toThrow(
      "alice.paseo is already registered.",
    );
  });
});

describe("ensureNotGranted", () => {
  test("from v2.0.1, sends the grantee to the governance path", async () => {
    protocolVersion = "2.0.1";
    grantee = HOLDER;
    await expect(ensureNotGranted(ctx, "alice", HOLDER)).rejects.toThrow(
      "dotns register domain --name alice --governance",
    );
  });

  test("from v2.0.1, tells a payer registering for the grantee that only the grantee can", async () => {
    protocolVersion = "2.0.1";
    grantee = STRANGER;
    const refusal = ensureNotGranted(ctx, "alice", STRANGER);
    await expect(refusal).rejects.toBeInstanceOf(NameGrantedError);
    await expect(refusal).rejects.toThrow("only that account can register it");
    await expect(refusal).rejects.not.toThrow("--governance");
  });

  test("from v2.0.1, registerName refuses a granted name before committing", async () => {
    protocolVersion = "2.0.1";
    grantee = HOLDER;
    await expect(registerName(ctx, "alice")).rejects.toBeInstanceOf(NameGrantedError);
    expect(writes).toEqual([]);
  });

  test("from v2.0.1, refuses anyone else", async () => {
    protocolVersion = "2.0.1";
    grantee = HOLDER;
    await expect(ensureNotGranted(ctx, "alice", STRANGER)).rejects.toThrow(
      `alice.paseo is granted to ${HOLDER} and cannot be registered by anyone else.`,
    );
  });

  test("from v2.0.1, passes a name without a live grant", async () => {
    protocolVersion = "2.0.1";
    await ensureNotGranted(ctx, "alice", STRANGER);
  });

  test("from v2.0.1, passes on a network without a whitelist", async () => {
    protocolVersion = "2.0.1";
    whitelist = zeroAddress;
    await ensureNotGranted(ctx, "alice", STRANGER);
    expect(reads).not.toContain("granteeOf");
  });

  test("before v2.0.1, leaves granted names to the paid path", async () => {
    grantee = HOLDER;
    await ensureNotGranted(ctx, "alice", STRANGER);
    expect(reads).not.toContain("granteeOf");
  });
});
