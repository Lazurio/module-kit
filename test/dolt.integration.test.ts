// The Dolt helpers against a real `dolt sql-server` of the pinned version.
// Runs only when DOLT_BIN names the binary (CI downloads Dolt 2.6.2 and
// checks its digest); otherwise every test is skipped.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import mysql from "mysql2/promise";
import {
  DoltError,
  doltBranchDatabase,
  doltCommit,
  doltDraftBranch,
  doltPublish,
} from "../src/dolt.ts";

const dolt = process.env.DOLT_BIN;
const run = dolt ? describe : describe.skip;

const alice = "0f3c2a1e-9b8d-4c7a-8e6f-1a2b3c4d5e6f";
const bob = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("no port")),
      );
    });
  });
}

run("dolt helpers against Dolt", () => {
  let home = "";
  let server: ChildProcess | undefined;
  let port = 0;
  const connect = (database?: string) =>
    mysql.createConnection({
      host: "127.0.0.1",
      port,
      user: "root",
      ...(database === undefined ? {} : { database }),
    });

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "module-kit-dolt-"));
    const env = { ...process.env, HOME: home };
    for (const args of [
      ["config", "--global", "--add", "user.name", "module-kit test"],
      ["config", "--global", "--add", "user.email", "test@example.invalid"],
    ])
      spawnSync(dolt as string, args, { env, cwd: home, stdio: "ignore" });
    port = await freePort();
    server = spawn(
      dolt as string,
      ["sql-server", "-H", "127.0.0.1", "-P", String(port)],
      { env, cwd: home, stdio: "ignore" },
    );
    for (let i = 0; i < 100; i++) {
      try {
        const c = await connect();
        await c.end();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    const c = await connect();
    await c.query("CREATE DATABASE deals");
    await c.query("USE deals");
    await c.query(
      "CREATE TABLE deal (id VARCHAR(40) PRIMARY KEY, amount INT, revision VARCHAR(40))",
    );
    await c.query("INSERT INTO deal VALUES ('42', 100, 'r0')");
    await c.query("CALL DOLT_COMMIT('-A', '-m', 'init')");
    for (const subject of [alice, bob])
      await c.query("CALL DOLT_BRANCH(?)", [doltDraftBranch({ subject })]);
    await c.end();
  }, 30_000);

  afterAll(() => {
    server?.kill();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  test("a save is a commit on the draft with the person and channel", async () => {
    const c = await connect(
      doltBranchDatabase("deals", doltDraftBranch({ subject: alice })),
    );
    await c.query(
      "UPDATE deal SET amount = 150, revision = 'r1' WHERE id = '42'",
    );
    await doltCommit(
      c,
      { kind: "person", subject: alice, channel: "mcp" },
      "production",
      "Deal 42: amount",
    );
    const [rows] = (await c.query(
      "SELECT committer, email, message FROM dolt_log LIMIT 1",
    )) as [Record<string, string>[], unknown];
    await c.end();
    expect(rows[0]?.committer).toBe(alice);
    expect(rows[0]?.email).toBe(`${alice}@subject.lazurio.invalid`);
    expect(rows[0]?.message).toBe(
      `Deal 42: amount\n\nLazurio-Subject: ${alice}\nLazurio-Channel: mcp`,
    );
  });

  test("a publication merges with --no-ff and keeps the save in main's history", async () => {
    const c = await connect(doltBranchDatabase("deals", "main"));
    await doltPublish(
      c,
      doltDraftBranch({ subject: alice }),
      { kind: "person", subject: alice, channel: "ui" },
      "production",
      "Published deal 42",
    );
    const [log] = (await c.query(
      "SELECT committer, message FROM dolt_log LIMIT 3",
    )) as [Record<string, string>[], unknown];
    const [deal] = (await c.query(
      "SELECT amount FROM deal WHERE id = '42'",
    )) as [Record<string, number>[], unknown];
    await c.end();
    expect(deal[0]?.amount).toBe(150);
    expect(log[0]?.message).toBe(
      `Published deal 42\n\nLazurio-Subject: ${alice}\nLazurio-Channel: ui`,
    );
    expect(log.some((row) => row.message?.startsWith("Deal 42: amount"))).toBe(
      true,
    );
  });

  test("a conflicting publication is record_changed and main stays", async () => {
    const draft = doltDraftBranch({ subject: bob });
    const b = await connect(doltBranchDatabase("deals", draft));
    await b.query(
      "UPDATE deal SET amount = 90, revision = 'r2' WHERE id = '42'",
    );
    await doltCommit(
      b,
      { kind: "person", subject: bob, channel: "ui" },
      "production",
      "Deal 42: amount",
    );
    await b.end();
    const c = await connect(doltBranchDatabase("deals", "main"));
    let code = "no error";
    try {
      await doltPublish(
        c,
        draft,
        { kind: "person", subject: bob, channel: "ui" },
        "production",
        "Published deal 42",
      );
    } catch (error) {
      code = error instanceof DoltError ? error.code : String(error);
    }
    const [deal] = (await c.query(
      "SELECT amount FROM deal WHERE id = '42'",
    )) as [Record<string, number>[], unknown];
    await c.end();
    expect(code).toBe("record_changed");
    expect(deal[0]?.amount).toBe(150);
  });
});
