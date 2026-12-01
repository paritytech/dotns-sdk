import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { redactRpcUrl } from "../../../src/cli/env";

describe("redactRpcUrl", () => {
  test("replaces a username and password", () => {
    expect(redactRpcUrl("wss://alice:s3cret@rpc.example/ws")).toBe("wss://***:***@rpc.example/ws");
  });

  test("replaces a username without a password", () => {
    expect(redactRpcUrl("wss://apikey@rpc.example")).toBe("wss://***@rpc.example/");
  });

  test("leaves a URL without credentials unchanged", () => {
    expect(redactRpcUrl("wss://rpc.example")).toBe("wss://rpc.example");
  });

  test("leaves a value that is not a URL unchanged", () => {
    expect(redactRpcUrl("not a url")).toBe("not a url");
  });
});

describe("checkRpcUrl", () => {
  test("warns once on remote ws:// with credentials redacted, never on wss:// or loopback", async () => {
    const cliRoot = path.resolve(import.meta.dir, "../../..");
    const scriptPath = path.join(os.tmpdir(), `dotns-rpc-url-check-${process.pid}.ts`);
    await fs.writeFile(
      scriptPath,
      [
        `import { checkRpcUrl } from "${cliRoot}/src/cli/env";`,
        `for (const url of [`,
        `  "ws://user:pw@remote.example:9944",`,
        `  "ws://user:pw@remote.example:9944",`,
        `  "wss://remote.example",`,
        `  "ws://127.0.0.1:9944",`,
        `  "ws://localhost:9944",`,
        `  "ws://[::1]:9944",`,
        `]) checkRpcUrl(url);`,
      ].join("\n"),
    );

    try {
      const child = Bun.spawn(["bun", "run", scriptPath], { stdout: "pipe", stderr: "pipe" });
      const stderr = await new Response(child.stderr).text();
      await child.exited;

      const warnings = stderr.split("\n").filter((line) => line.includes("unencrypted ws://"));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("ws://***:***@remote.example:9944");
      expect(stderr).not.toContain("pw@");
    } finally {
      await fs.rm(scriptPath, { force: true });
    }
  });
});
