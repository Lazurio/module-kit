/**
 * @lazurio/module-kit/dolt — what every `app/v4` Module's data port does the
 * same way over Dolt (LazurioPlatform `docs/module-databases.md` §5 and §7,
 * the Module Standard's "Effects and publication" and "One data port").
 *
 * The port itself (`app/v4/src/data/store.ts`) stays the Module's: it knows
 * its tables. This file holds only the parts that must not differ between
 * Modules: the draft branch's name, the commit of a save and of a
 * publication with its author and channel, a publication's conflict as
 * `record_changed`, and a new revision. It has no dependency: it talks to
 * any connection that has `query(sql, params)`, as a `mysql2/promise`
 * connection does.
 */

import { randomUUID } from "node:crypto";

/** The channel a change came by (Module Standard, "Author and channel"). */
export type DoltChannel = "ui" | "mcp" | "webmcp" | "import" | "cli" | "api";

/** Who made a change, as the App knows it (contract §7). */
export type DoltIdentity =
  | Readonly<{ kind: "person"; subject: string; channel: DoltChannel }>
  | Readonly<{ kind: "service"; service: string }>
  | Readonly<{ kind: "release"; release: string }>
  /** In an Environment only (the synthetic database): a caller without a
   * person, recorded by the Environment's identity. */
  | Readonly<{
      kind: "environment";
      environment: string;
      channel?: DoltChannel;
    }>;

/** Whether the App writes the production database (the Application) or the
 * synthetic one (STAGING and DEV). In production an `environment` identity
 * is refused: every production write names a person, a service or a release
 * (contract §7, `identity_unavailable`). */
export type DoltTarget = "production" | "synthetic";

/** The one method this file needs of a connection. */
export interface DoltQueryable {
  query(sql: string, params?: readonly unknown[]): Promise<unknown>;
}

export type DoltErrorCode =
  | "identity_unavailable"
  | "invalid_identity"
  | "invalid_branch"
  | "record_changed";

export class DoltError extends Error {
  readonly code: DoltErrorCode;
  constructor(code: DoltErrorCode, message: string) {
    super(message);
    this.name = "DoltError";
    this.code = code;
  }
}

const SUBJECT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RELEASE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/;
const CHANNELS: readonly DoltChannel[] = [
  "ui",
  "mcp",
  "webmcp",
  "import",
  "cli",
  "api",
];

function checkIdentity(identity: DoltIdentity, target: DoltTarget): void {
  const bad = (what: string) =>
    new DoltError("invalid_identity", `A Dolt change's ${what} is not valid`);
  switch (identity.kind) {
    case "person":
      if (!SUBJECT.test(identity.subject)) throw bad("subject");
      if (!CHANNELS.includes(identity.channel)) throw bad("channel");
      return;
    case "service":
      if (!SLUG.test(identity.service) || identity.service.length > 63)
        throw bad("service");
      return;
    case "release":
      if (!RELEASE.test(identity.release)) throw bad("release");
      return;
    case "environment":
      if (target === "production")
        throw new DoltError(
          "identity_unavailable",
          "A production write needs a person, a service or a release",
        );
      if (!SLUG.test(identity.environment.replaceAll(".", "-")))
        throw bad("environment");
      if (
        identity.channel !== undefined &&
        !CHANNELS.includes(identity.channel)
      )
        throw bad("channel");
      return;
  }
}

/** The draft branch of a person (production) or of an Environment
 * (synthetic): `draft/<subject>` or `draft/<environment>` (contract §5). */
export function doltDraftBranch(
  owner: Readonly<{ subject: string }> | Readonly<{ environment: string }>,
): string {
  if ("subject" in owner) {
    if (!SUBJECT.test(owner.subject))
      throw new DoltError("invalid_branch", "A draft's subject is not valid");
    return `draft/${owner.subject}`;
  }
  if (!SLUG.test(owner.environment.replaceAll(".", "-")))
    throw new DoltError("invalid_branch", "A draft's Environment is not valid");
  return `draft/${owner.environment}`;
}

/** The database name of a pool held on one branch, `<database>/<branch>`
 * (contract §5), so a pooled connection cannot leave it. */
export function doltBranchDatabase(database: string, branch: string): string {
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(database))
    throw new DoltError("invalid_branch", "The database name is not valid");
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/.test(
      branch,
    ) ||
    branch.includes("..")
  )
    throw new DoltError("invalid_branch", "The branch name is not valid");
  return `${database}/${branch}`;
}

/** The `--author` and the message trailers of a change, by the Module
 * Standard's rule for Dolt: a person is the author with
 * `Lazurio-Subject` and `Lazurio-Channel`; a service, a release and an
 * Environment leave the host's or the Environment's identity as the author
 * (`author` null) and add their own trailers. */
export function doltAttribution(
  identity: DoltIdentity,
  target: DoltTarget,
): Readonly<{ author: string | null; trailers: readonly string[] }> {
  checkIdentity(identity, target);
  switch (identity.kind) {
    case "person":
      return {
        author: `${identity.subject} <${identity.subject}@subject.lazurio.invalid>`,
        trailers: [
          `Lazurio-Subject: ${identity.subject}`,
          `Lazurio-Channel: ${identity.channel}`,
        ],
      };
    case "service":
      return {
        author: null,
        trailers: [
          `Lazurio-Service: ${identity.service}`,
          "Lazurio-Channel: api",
        ],
      };
    case "release":
      return {
        author: null,
        trailers: [`Lazurio-Release: ${identity.release}`],
      };
    case "environment":
      return {
        author: null,
        trailers:
          identity.channel === undefined
            ? []
            : [`Lazurio-Channel: ${identity.channel}`],
      };
  }
}

/** One line of summary, never personal data (contract §7): no line breaks,
 * at most 200 characters. */
function summaryLine(summary: string): string {
  const line = summary.replace(/\s+/g, " ").trim();
  if (line === "" || line.length > 200)
    throw new DoltError(
      "invalid_identity",
      "A change needs a one-line summary",
    );
  return line;
}

/** The `DOLT_COMMIT` call of a change on the current branch: its SQL with
 * placeholders and their values. Every save on a draft and every write to a
 * data layer without drafts ends with it (contract §5). */
export function doltCommitCall(
  identity: DoltIdentity,
  target: DoltTarget,
  summary: string,
): Readonly<{ sql: string; params: readonly string[] }> {
  const { author, trailers } = doltAttribution(identity, target);
  const message = [summaryLine(summary), "", ...trailers].join("\n").trimEnd();
  return author === null
    ? { sql: "CALL DOLT_COMMIT('-A', '-m', ?)", params: [message] }
    : {
        sql: "CALL DOLT_COMMIT('-A', '--author', ?, '-m', ?)",
        params: [author, message],
      };
}

/** Commits what the current transaction changed on the connection's branch,
 * as a save on a draft (contract §5). */
export async function doltCommit(
  connection: DoltQueryable,
  identity: DoltIdentity,
  target: DoltTarget,
  summary: string,
): Promise<void> {
  const call = doltCommitCall(identity, target, summary);
  await connection.query(call.sql, call.params);
}

/** Publishes a draft branch into `main` with the publisher's author and
 * channel: one `DOLT_MERGE --no-ff`, so the publication is its own commit and
 * the draft's commits, each with its saver, stay in `main`'s history. A
 * conflict is `record_changed`: the merge is aborted and `main` stays. The
 * connection must be on `main` (a pool on `<database>/main`). */
export async function doltPublish(
  connection: DoltQueryable,
  draft: string,
  identity: DoltIdentity,
  target: DoltTarget,
  summary: string,
): Promise<void> {
  doltBranchDatabase("x", draft);
  const { author, trailers } = doltAttribution(identity, target);
  const message = [summaryLine(summary), "", ...trailers].join("\n").trimEnd();
  const args =
    author === null
      ? {
          sql: "CALL DOLT_MERGE('--no-ff', '-m', ?, ?)",
          params: [message, draft],
        }
      : {
          sql: "CALL DOLT_MERGE('--no-ff', '--author', ?, '-m', ?, ?)",
          params: [author, message, draft],
        };
  const changed = () =>
    new DoltError(
      "record_changed",
      "Someone published a change to the same records first",
    );
  let result: unknown;
  try {
    result = await connection.query(args.sql, args.params);
  } catch (error) {
    // With `@@dolt_allow_commit_conflicts` off, as by default, Dolt refuses
    // a conflicting merge in the transaction itself and rolls it back.
    if (
      /conflict|constraint violation/i.test(String((error as Error)?.message))
    )
      throw changed();
    throw error;
  }
  if (mergeConflicted(result)) {
    await connection.query("CALL DOLT_MERGE('--abort')");
    throw changed();
  }
}

/** Whether a `DOLT_MERGE` result reports conflicts: its row's `conflicts`
 * column above 0 (mysql2 returns `[rows, fields]`). */
function mergeConflicted(result: unknown): boolean {
  const rows =
    Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;
  if (!Array.isArray(rows)) return false;
  return rows.some(
    (row) =>
      typeof row === "object" &&
      row !== null &&
      Number((row as Record<string, unknown>).conflicts ?? 0) > 0,
  );
}

/** A new revision for a record: random and unique per write, never derived
 * from the content or a counter (Module Standard, "One data port"). */
export function newRevision(): string {
  return randomUUID();
}
