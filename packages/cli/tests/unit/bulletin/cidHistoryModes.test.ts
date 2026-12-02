import { expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// The history path is fixed from the home directory at import, so the write runs in a child
// process with its own HOME.
async function addRecordUnderHome(home: string): Promise<void> {
  const cliRoot = path.resolve(import.meta.dir, "../../..");
  const scriptPath = path.join(home, "add-record.ts");
  await fs.writeFile(
    scriptPath,
    [
      `import { addUploadRecord } from "${cliRoot}/src/bulletin/cidHistory";`,
      `await addUploadRecord({ cid: "bafytest", path: "/tmp/site", type: "directory", size: 1 });`,
    ].join("\n"),
  );
  const child = Bun.spawn(["bun", "run", scriptPath], {
    env: { ...process.env, HOME: home },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = await new Response(child.stderr).text();
  expect(await child.exited, stderr).toBe(0);
}

test("creates the history directory as 0700 and the history file as 0600", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "dotns-history-modes-"));
  try {
    await addRecordUnderHome(home);

    expect((await fs.stat(path.join(home, ".dotns"))).mode & 0o777).toBe(0o700);
    expect((await fs.stat(path.join(home, ".dotns", "uploads.json"))).mode & 0o777).toBe(0o600);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("tightens a history directory and file written by an earlier version", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "dotns-history-modes-"));
  try {
    const historyDir = path.join(home, ".dotns");
    await fs.mkdir(historyDir, { mode: 0o755 });
    await fs.chmod(historyDir, 0o755);
    await fs.writeFile(path.join(historyDir, "uploads.json"), "[]", { mode: 0o644 });
    await fs.chmod(path.join(historyDir, "uploads.json"), 0o644);

    await addRecordUnderHome(home);

    expect((await fs.stat(historyDir)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(path.join(historyDir, "uploads.json"))).mode & 0o777).toBe(0o600);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});
