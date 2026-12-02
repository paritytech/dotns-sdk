import { expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function runCli(args: string[]): Promise<string> {
  const cliEntry = path.resolve(import.meta.dir, "../../../src/cli/index.ts");
  const child = Bun.spawn(["bun", "run", cliEntry, ...args], { stdout: "pipe", stderr: "pipe" });
  const stderr = await new Response(child.stderr).text();
  await child.exited;
  return stderr;
}

test("--password prints a security warning on stderr", async () => {
  const keystorePath = await fs.mkdtemp(path.join(os.tmpdir(), "dotns-password-flag-"));
  try {
    const stderr = await runCli([
      "auth",
      "list",
      "--keystore-path",
      keystorePath,
      "--password",
      "correct-horse-battery",
    ]);
    expect(stderr).toContain("--password exposes the keystore password");
  } finally {
    await fs.rm(keystorePath, { recursive: true, force: true });
  }
});

test("no warning without --password", async () => {
  const keystorePath = await fs.mkdtemp(path.join(os.tmpdir(), "dotns-password-flag-"));
  try {
    const stderr = await runCli(["auth", "list", "--keystore-path", keystorePath]);
    expect(stderr).not.toContain("--password exposes");
  } finally {
    await fs.rm(keystorePath, { recursive: true, force: true });
  }
});
