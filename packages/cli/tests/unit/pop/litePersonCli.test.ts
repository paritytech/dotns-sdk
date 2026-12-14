import { expect, test } from "bun:test";
import { runDotnsCli } from "../../_helpers/cliHelpers";

test("pop devicehood status rejects a key URI without a recovery phrase before connecting", async () => {
  const result = await runDotnsCli(["pop", "devicehood", "status", "--key-uri", "//Alice"], {
    DOTNS_MNEMONIC: undefined,
    DOTNS_KEY_URI: undefined,
  });
  expect(result.exitCode).toBe(1);
  expect(result.standardError).toContain(
    "The credential does not contain a BIP-39 recovery phrase, so the devicehood key cannot be derived from it.",
  );
  expect(result.combinedOutput).not.toContain("People chain");
});

test("pop devicehood register --json without --yes stops before connecting", async () => {
  const result = await runDotnsCli(
    [
      "pop",
      "devicehood",
      "register",
      "--json",
      "--mnemonic",
      "bottom drive obey lake curtain smoke basket hold race lonely fit walk",
    ],
    { DOTNS_MNEMONIC: undefined, DOTNS_KEY_URI: undefined },
  );
  expect(result.exitCode).toBe(1);
  expect(result.combinedOutput).toContain("--json requires --yes");
  expect(result.combinedOutput).not.toContain("People chain");
});
