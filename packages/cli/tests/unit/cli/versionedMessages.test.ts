import { afterEach, describe, expect, mock, test } from "bun:test";
import * as realContext from "../../../src/core/context";

let declared: string | undefined;
const realRead = realContext.read;

function versionRead(...args: Parameters<typeof realContext.read>): Promise<unknown> {
  const functionName = args[3];
  if (declared !== undefined && functionName === "protocolRegistry") {
    return Promise.resolve("0x00000000000000000000000000000000000000aa");
  }
  if (declared !== undefined && functionName === "protocolVersion") {
    return Promise.resolve(declared);
  }
  return realRead(...args);
}

mock.module("../../../src/core/context", () => ({ ...realContext, read: versionRead }));

const { describeCrossPayment } = await import("../../../src/cli/commands/register");
const { releaseClearingWarning } = await import("../../../src/cli/commands/escrow");

const ctx = {
  contracts: { DOTNS_REGISTRAR_CONTROLLER: "0x00000000000000000000000000000000000000cc" },
} as unknown as realContext.DotnsContext;

afterEach(() => {
  declared = undefined;
});

describe("describeCrossPayment", () => {
  test("before v2.0.1, the price goes to the protocol fee pot", async () => {
    declared = "1.1.0";
    expect(await describeCrossPayment(ctx)).toBe(
      "caller pays the price into the protocol fee pot; owner receives the name",
    );
  });

  test("from v2.0.1, the price is the owner's refundable deposit", async () => {
    declared = "2.0.1";
    expect(await describeCrossPayment(ctx)).toBe(
      "caller pays the price into the owner's refundable deposit; owner receives the name",
    );
  });
});

describe("releaseClearingWarning", () => {
  test("before v2.0.1, release leaves the records in place", async () => {
    declared = "1.1.0";
    expect(await releaseClearingWarning(ctx, "alice")).toBeNull();
  });

  test("from v2.0.1, release warns that records and subnames are cleared", async () => {
    declared = "2.0.1";
    const warning = await releaseClearingWarning(ctx, "alice");
    expect(warning).toContain("Releasing alice clears its records and subnames");
    expect(warning).toContain("redeeming does not restore them");
  });
});
