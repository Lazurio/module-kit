import { describe, expect, test } from "bun:test";
import {
  DoltError,
  doltAttribution,
  doltBranchDatabase,
  doltCommit,
  doltCommitCall,
  doltDraftBranch,
  doltPublish,
  newRevision,
} from "../src/dolt.ts";

const subject = "0f3c2a1e-9b8d-4c7a-8e6f-1a2b3c4d5e6f";
const person = { kind: "person", subject, channel: "mcp" } as const;
const code = async (run: () => unknown) => {
  try {
    await run();
  } catch (error) {
    return error instanceof DoltError ? error.code : String(error);
  }
  return "no error";
};
const recorder = (answer: (sql: string) => unknown = () => [[], []]) => {
  const calls: { sql: string; params: readonly unknown[] | undefined }[] = [];
  return {
    calls,
    connection: {
      query: async (sql: string, params?: readonly unknown[]) => {
        calls.push({ sql, params });
        return answer(sql);
      },
    },
  };
};

describe("dolt attribution", () => {
  test("a person is the author, with subject and channel trailers", () => {
    expect(doltAttribution(person, "production")).toEqual({
      author: `${subject} <${subject}@subject.lazurio.invalid>`,
      trailers: [`Lazurio-Subject: ${subject}`, "Lazurio-Channel: mcp"],
    });
  });

  test("a service and a release leave the host as author and add their trailer", () => {
    expect(
      doltAttribution({ kind: "service", service: "deals" }, "production"),
    ).toEqual({
      author: null,
      trailers: ["Lazurio-Service: deals", "Lazurio-Channel: api"],
    });
    expect(
      doltAttribution({ kind: "release", release: "v1.4.0" }, "production"),
    ).toEqual({ author: null, trailers: ["Lazurio-Release: v1.4.0"] });
  });

  test("an Environment without a person only in the synthetic database", async () => {
    const environment = {
      kind: "environment",
      environment: "vm-01.example",
    } as const;
    expect(doltAttribution(environment, "synthetic")).toEqual({
      author: null,
      trailers: [],
    });
    expect(await code(() => doltAttribution(environment, "production"))).toBe(
      "identity_unavailable",
    );
  });

  test("refuses a malformed subject, service, release or channel", async () => {
    for (const identity of [
      { kind: "person", subject: "Bob", channel: "mcp" },
      { kind: "person", subject, channel: "email" },
      { kind: "service", service: "Deals!" },
      { kind: "release", release: "v1\nLazurio-Subject: x" },
    ] as const)
      expect(
        await code(() => doltAttribution(identity as never, "production")),
      ).toBe("invalid_identity");
  });
});

describe("dolt branches", () => {
  test("a draft per person in production, per Environment in the synthetic database", () => {
    expect(doltDraftBranch({ subject })).toBe(`draft/${subject}`);
    expect(doltDraftBranch({ environment: "vm-01.example" })).toBe(
      "draft/vm-01.example",
    );
  });

  test("a pool's database names its branch, and refuses what could leave it", async () => {
    expect(doltBranchDatabase("deals", "main")).toBe("deals/main");
    expect(doltBranchDatabase("deals_synthetic", `draft/${subject}`)).toBe(
      `deals_synthetic/draft/${subject}`,
    );
    for (const [db, branch] of [
      ["Deals", "main"],
      ["deals", "../main"],
      ["deals", "main; DROP"],
    ] as const)
      expect(await code(() => doltBranchDatabase(db, branch))).toBe(
        "invalid_branch",
      );
  });
});

describe("dolt commit and publish", () => {
  test("a save commits with the author and the trailers, values as parameters", async () => {
    expect(doltCommitCall(person, "production", "Saved deal 42")).toEqual({
      sql: "CALL DOLT_COMMIT('-A', '--author', ?, '-m', ?)",
      params: [
        `${subject} <${subject}@subject.lazurio.invalid>`,
        `Saved deal 42\n\nLazurio-Subject: ${subject}\nLazurio-Channel: mcp`,
      ],
    });
    const { calls, connection } = recorder();
    await doltCommit(
      connection,
      { kind: "release", release: "v2.0.0" },
      "production",
      "Migration 0007",
    );
    expect(calls).toEqual([
      {
        sql: "CALL DOLT_COMMIT('-A', '-m', ?)",
        params: ["Migration 0007\n\nLazurio-Release: v2.0.0"],
      },
    ]);
  });

  test("a summary is one line", async () => {
    expect(doltCommitCall(person, "production", "a\nb").params[1]).toBe(
      `a b\n\nLazurio-Subject: ${subject}\nLazurio-Channel: mcp`,
    );
    expect(await code(() => doltCommitCall(person, "production", " "))).toBe(
      "invalid_identity",
    );
  });

  test("a publication merges with --no-ff and the publisher", async () => {
    const { calls, connection } = recorder(() => [
      [{ hash: "abc", fast_forward: 0, conflicts: 0 }],
      [],
    ]);
    await doltPublish(
      connection,
      `draft/${subject}`,
      { ...person, channel: "ui" },
      "production",
      "Published 3 deals",
    );
    expect(calls).toEqual([
      {
        sql: "CALL DOLT_MERGE('--no-ff', '--author', ?, '-m', ?, ?)",
        params: [
          `${subject} <${subject}@subject.lazurio.invalid>`,
          `Published 3 deals\n\nLazurio-Subject: ${subject}\nLazurio-Channel: ui`,
          `draft/${subject}`,
        ],
      },
    ]);
  });

  test("a conflict is record_changed, reported or refused", async () => {
    const reported = recorder((sql) =>
      sql.includes("--abort") ? [[], []] : [[{ conflicts: 1 }], []],
    );
    expect(
      await code(() =>
        doltPublish(reported.connection, "draft/x", person, "production", "P"),
      ),
    ).toBe("record_changed");
    expect(reported.calls.at(-1)?.sql).toBe("CALL DOLT_MERGE('--abort')");
    const refused = {
      query: async () => {
        throw new Error("merge has unresolved conflicts");
      },
    };
    expect(
      await code(() =>
        doltPublish(refused, "draft/x", person, "production", "P"),
      ),
    ).toBe("record_changed");
  });
});

test("a revision is new for every write", () => {
  const a = newRevision();
  expect(a).not.toBe(newRevision());
  expect(a).toMatch(/^[0-9a-f-]{36}$/);
});
