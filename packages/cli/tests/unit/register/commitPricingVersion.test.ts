import { beforeEach, describe, expect, mock, test } from "bun:test";
import { keccak256, toHex, type Hex } from "viem";
import * as realContext from "../../../src/core/context";

const OWNER = "0x00000000000000000000000000000000000000ee";

// The live cost-model version, read when sealing, and the versions the controller stamps on
// successive commits.
let liveVersion: bigint;
let stampedVersions: bigint[];
const stampedByCommitment = new Map<Hex, bigint>();
const committed: Hex[] = [];

function fakeRead(
  _ctx: unknown,
  _address: string,
  _abi: unknown,
  functionName: string,
  args: unknown[],
): unknown {
  if (functionName === "protocolRegistry") return "0x00000000000000000000000000000000000000ff";
  if (functionName === "tldNode") return `0x${"11".repeat(32)}`;
  if (functionName === "tld") return ".paseo";
  if (functionName === "get") return "0x00000000000000000000000000000000000000c0";
  if (functionName === "currentVersion") return liveVersion;
  if (functionName === "makeCommitment") {
    const registration = args[0] as { secret: Hex; pricingVersion: bigint };
    return keccak256(toHex(`${registration.secret}:${registration.pricingVersion}`));
  }
  if (functionName === "committedPricingVersion") return stampedByCommitment.get(args[0] as Hex);
  throw new Error(`unexpected read: ${functionName}`);
}

function fakeWrite(
  _ctx: unknown,
  _address: string,
  _value: bigint,
  _abi: unknown,
  functionName: string,
  args: unknown[],
): string {
  if (functionName !== "commit") throw new Error(`unexpected write: ${functionName}`);
  const commitment = args[0] as Hex;
  committed.push(commitment);
  const stamped = stampedVersions.shift()!;
  stampedByCommitment.set(commitment, stamped);
  liveVersion = stamped;
  return "0xtx-commit";
}

mock.module("../../../src/core/context", () => ({
  ...realContext,
  read: fakeRead,
  write: fakeWrite,
}));

const { clearTldInfoCache } = await import("../../../src/core/naming");
const { commitRegistration } = await import("../../../src/commands/register");

const ctx = {
  clientWrapper: {},
  contracts: {
    DOTNS_REGISTRAR_CONTROLLER: "0x00000000000000000000000000000000000000aa",
    DOTNS_REGISTRY: "0x00000000000000000000000000000000000000cc",
  },
} as unknown as realContext.DotnsContext;

const opts = { owner: OWNER, governance: true } as const;

beforeEach(() => {
  liveVersion = 1n;
  stampedVersions = [];
  stampedByCommitment.clear();
  committed.length = 0;
  clearTldInfoCache();
});

describe("commitRegistration", () => {
  test("keeps a commitment stamped with the sealed version", async () => {
    stampedVersions = [1n];
    const result = await commitRegistration(ctx, "alice", opts);
    expect(committed).toEqual([result.commitment]);
    expect(result.registration.pricingVersion).toBe(1n);
  });

  test("commits again at the new version after a rotation", async () => {
    stampedVersions = [2n, 2n];
    const rotations: [bigint, bigint][] = [];
    const result = await commitRegistration(ctx, "alice", opts, {
      onPricingRotated: (sealed, stamped) => rotations.push([sealed, stamped]),
    });
    expect(rotations).toEqual([[1n, 2n]]);
    expect(committed).toHaveLength(2);
    expect(result.commitment).toBe(committed[1]!);
    expect(result.registration.pricingVersion).toBe(2n);
  });

  test("fails when the version moves again on the second commit", async () => {
    stampedVersions = [2n, 3n];
    await expect(commitRegistration(ctx, "alice", opts)).rejects.toThrow(
      "pricing version changed again while committing (sealed 2, stamped 3)",
    );
    expect(committed).toHaveLength(2);
  });
});
