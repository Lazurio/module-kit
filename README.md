# @lazurio/module-kit

Runtime helpers for Apps that follow the **Lazurio Module Standard**: read the
listener a Lazurio Platform assigned, answer health, shut down cleanly on
`SIGTERM`, learn who came to the App and with which application role, and
offer the App's tools to agents through `/mcp` and WebMCP.

This is the **only shared runtime library of a Module**. It stays small on
purpose: reading the runtime environment, health, shutdown and dev server
options, and the one tool contract for agents. It is not a framework, it has
no runtime dependencies, and anything beyond that belongs in the Module itself.

## Install

```sh
bun add github:Lazurio/module-kit#v0.11.0
```

The package ships TypeScript sources (`exports` and `types` point at
`src/index.ts`). Bun runs them natively and there is no build step. The source
uses only erasable syntax and compiles under `strict`,
`noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`.

## The rule it enforces

An App reads its host and port **only** from
`LAZURIO_RUNTIME_LISTENER_<ID>_HOST` and `LAZURIO_RUNTIME_LISTENER_<ID>_PORT`,
and its browser origin from `LAZURIO_RUNTIME_LISTENER_<ID>_EXTERNAL_ORIGIN`
(hosted entrypoint only). `<ID>` is the listener id upper-cased, with `-`
mapped to `_`. When a variable is missing or invalid, the helpers throw
`ModuleKitError` with code `listener-missing`, and the message names the exact
variable. They never fall back to `PORT`, `LAZURIO_RUNTIME_HOST`/`_PORT`, lease
files or defaults. The standard says such an App does not run and exits with
code 2:

```ts
import { type Listener, listener, ModuleKitError } from "@lazurio/module-kit";

let app: Listener;
try {
  app = listener("app");
} catch (error) {
  if (!(error instanceof ModuleKitError)) throw error;
  console.error(error.message);
  process.exit(2);
}
```

## API

| Function | Returns |
| --- | --- |
| `listener(id, env = process.env)` | `{ host, port, externalOrigin }` (`externalOrigin` is `null` unless hosted); throws `listener-missing`; `listener-socket` when the runtime names only a socket |
| `endpoint(id, env = process.env)` | where the App listens: `{ socket, host: null, port: null, externalOrigin }` when `LAZURIO_RUNTIME_LISTENER_<ID>_SOCKET` names a unix socket (an Application host), else `{ socket: null, host, port, externalOrigin }` |
| `serveOptions(id, env = process.env)` | `{ unix }` or `{ hostname, port }` for `Bun.serve`; it never removes a file at the socket path (the Application host removes a socket left by a crash before the start) |
| `deployment(env = process.env)` | `production` on an Application host, else `environment` (also exported from `/tools`) |
| `listeners(env)` | every listener as `{ id, host, port, externalOrigin }`, from `LAZURIO_RUNTIME_LISTENERS_JSON` when present, else derived from `LAZURIO_RUNTIME_LISTENER_*`; a malformed JSON value throws `listeners-invalid` |
| `runtimeIdentity(env)` | `{ schemaVersion, appId, entrypointId }` from `LAZURIO_RUNTIME_SCHEMA_VERSION`, `_APP_ID` and `_ENTRYPOINT_ID`, or `null` |
| `allowedHosts(id, env)` | the external origin's hostname (if any) plus `localhost`, `127.0.0.1` and `::1`; never a wildcard |
| `viteShutdownPlugin({ closeTimeoutMs = 2000 })` | Vite plugin: SIGTERM/SIGINT closes every connection, bounds `server.close()` and exits 0 (Vite alone reports 128 + signal and an open keep-alive connection can hold `close()`); use in `vite.config.ts` `plugins` for dev and preview |
| `viteServerOptions(id, env)` | `{ host, port, strictPort: true, allowedHosts }` for Vite `server` |
| `bunDevFramePlugin({ lang })`, `devFrameHtml(html, options)` | the same DEV frame for an App whose development run bundles its page with Bun (`[serve.static] plugins` in `bunfig.toml`); `devFrameHtml` is the page as a string, the tags before its real `</body>` |
| `viteDevFramePlugin({ lang })` | Vite plugin for `vite serve`: the DEV frame of the Module's app (decision 0249). Only in a DEV run, where `LAZURIO_RUNTIME_SHELL_SCRIPT` names Lazurio's shell script, it inserts that script and `<lazurio-buddy version="dev">` and marks `<html data-lazurio-shell="host">`; any other run, a build, STAGING and PROD get nothing. Throws `dev-frame-invalid` for an address that is not `https` or the loopback, or a `lang` that is no language tag |
| `astroServerOptions(id, env)` | `{ host, port, allowedHosts }` for Astro `server` |
| `health(ready)` | `(req) => Promise<Response>`: 200 `{"status":"ok"}` when `ready()` is true, else (or when it throws) 503 `{"status":"starting"}` |
| `withHealth(handler, path = "/healthz", ready = () => true)` | a `Bun.serve` fetch handler that answers `path` with `health(ready)` and passes everything else on |
| `onShutdown(fn, { timeoutMs = 10_000 })` | on `SIGTERM`/`SIGINT`, runs `fn` once and exits 0; exits 1 if `fn` throws or does not finish within `timeoutMs`; returns a function that removes the handlers |
| `requireEnvironment(names, env)` | the values as a record; throws `environment-missing` naming every absent or empty variable |
| `dataRepository(declared, env)` | the data repository the App opens (what it hands repository-db as `expect`): `declared`, or in an Environment the local copy the Platform names in `LAZURIO_RUNTIME_DATA_REPOSITORY` (`{"remote":"<absolute path>","branch":"<branch>"}`); throws `data-repository-invalid` for another remote, a malformed value or any value in production |
| `database(service?, env)` | an `app/v4` App's database connection as `mysql2` connection options `{ host, port, user, password, database }`, read fail-closed at start from the variables Machines hands an Application (`LAZURIO_RUNTIME_SECRET_LAZURIO_SERVICE_<ID>_HOST`, `_PORT`, `_USER`, `_PASSWORD`, `_DATABASE`) and that the Platform is to hand STAGING and DEV for the synthetic database (LazurioPlatform `docs/module-databases.md`, version 2). Without `service`, the one service that has `_DATABASE`. Throws `environment-missing` naming a missing variable, and `database-invalid` for several services, a bad port, database name or service id. No message holds the password. `databaseVariableKeys(service)` names the five variables |

| `appAccess(request, id = "app", env)` | who came to the App for this request and with which application role: always `{ entry, appRole, person, source, reason }`, see [Who came and with which role](#who-came-and-with-which-role) |
| `isLazurioUsername(value)` | whether a value is a Lazurio username (3–39 lowercase letters and digits, single dashes between them, not UUID-shaped, not a service account) |

`ModuleKitError.code` is one of `listener-missing`, `listeners-invalid`,
`environment-missing` or `data-repository-invalid`.

### The data repository in STAGING

An App with repository-db data passes `dataRepository(declared)` as
repository-db's `expect`, never its declared remote and branch directly:

```ts
import { dataRepository } from "@lazurio/module-kit";
import declared from "../config/data-repository.json";

createSyncHost({ mountRoot, expect: { ...dataRepository(declared), within: moduleRoot } });
```

STAGING's data branch lives only in its Environment (decision 0249, addendum
of 2026-12-06): a branch `env/<Environment>` of a local copy of the data
repository. The Platform names that copy in `LAZURIO_RUNTIME_DATA_REPOSITORY`,
so the same App opens it there and its declared repository everywhere else.
The variable is refused in production, so an Application always opens its
declared repository.

## Who came and with which role

Lazurio decides who may open a Module's App and with which application role,
Application Admin or Application User, and the Organization decides in the
Module's code what each role may do (Lazurio decisions 0231 and 0234).
`appRole` carries the role as a stable value, `"admin"` for the Application
Admin and `"user"` for the Application User; the values do not change with the
names. `appAccess` is the only way a Module learns it, and its answer is the
stable contract: its fields and values never change meaning or disappear, and
new information comes as new fields. The contract is the Module Standard's
"Who came and with which role" in Lazurio Platform (`docs/module-standard.md`).

```ts
import { appAccess } from "@lazurio/module-kit";

// inside Bun.serve fetch(request), on every request, including APIs
const access = appAccess(request, "app");
if (access.appRole === null)
  return new Response("Lazurio did not say who you are.", { status: 403 });
const mayApprove = access.appRole === "admin"; // the Organization's own rule
const author = access.person?.subject ?? null; // null: from inside the Environment
```

Every answer has the same five fields (a `service` also names the calling Module in `service`, and the view preview below adds `preview`):

| `entry` | `appRole` | `person` | `source` | `reason` | When |
| --- | --- | --- | --- | --- | --- |
| `environment` | `admin` | subject and username | `gateway` | `null` | the person has the whole Environment where the App runs |
| `app` | `admin` or `user` | subject and username | `gateway` | `null` | the person has this App only, with the application role the Organization gave them |
| `service` | `null` | `null` | `gateway` | `null` | another Module's App calling this App's API through the gateway's own socket for that pair (`X-Lazurio-Entry: service`, `X-Lazurio-Service: <slug>`): a service, never a person, and no tool for agents is offered to it. What it may do through the API is this App's to decide |
| `local` | `admin` | `null` | `null` | `not-hosted`, `not-through-gateway`, `local-entry` | from inside the Environment: no gateway in front of the App (a person's own computer), a request to a loopback address (a sibling, a script, an agent), or the Environment browser's local entry. **Never in production** (`deployment()`): on an Application host both are `unknown` |
| `unknown` | `null` | `null` | `null` | `no-identity` | through the gateway without a valid statement, a `Host` that is neither the App's hostname nor loopback, or in production anything from inside the server or without the App's external origin: no role, show "unavailable" |

**The view preview of a Module version** (STAGING in an Environment).
Whoever has the whole Environment may choose, in the frame's label that
Lazurio's overlay draws, to see the App as an Application User. The overlay
sets the cookie `lazurio-view=user` (`VIEW_PREVIEW_COOKIE`) on the App's own
origin, and `appAccess` then answers `entry: "app"`, `appRole: "user"`, the
same person, and `preview: "user"`. It is a view, never access control: the
person still has the whole Environment, its source and its data.

- **STAGING only.** It needs the person the Environment's gateway states. DEV
  runs on loopback as the `local` entry, which names no person, so a DEV run
  never becomes a preview; the label does not offer it there.
- **It only narrows.** Only `environment` becomes a preview. `app`, `local`,
  `service` and `unknown` stay as they are, and any other value, a repeated
  cookie or none means no preview.
- **Never in production.** On an Application host (`deployment()` is
  `production`) the cookie means nothing.
- **Who writes stays the person's.** `dataWriter` decides a preview by the real
  entry, the whole Environment, so the App shows what an Application User may do
  in a production Application that writes, not the read-only mode of a person
  who has only the App in STAGING.
- **The label asks first.** `get_app_context` answers `preview_supported: true`
  and `preview: "user"` or `null`. The overlay asks it on the App's origin before
  it offers the view as an Application User, and turns the view off again when
  the App does not confirm it. An App on an older module-kit is not offered the
  view. The view "without access" needs nothing from the App: the overlay draws
  the gateway's own card over the page.
- **Test it** with `gatewayRequest(path, { caller: { role: "environment",
  preview: "user" } })` from `@lazurio/module-kit/tools/testing`.

`source` says who stated the person: `gateway` today, from its own admission
answer after removing every copy a client sent; an identity signed by Lazurio
Auth for use outside the Environment will come as `auth`. A request whose
`Host` names the App's external hostname, in any letter case, with any port or
a trailing dot, as the gateway matches it, counts only by the gateway's
statement; a missing, repeated or malformed statement is `unknown`, never a
role.

- **Enforce on the server, per request.** Check the role for every request,
  including APIs, downloads, WebSockets and direct URLs, never only by hiding a
  button, and never cache it: after another account signs in, the next request
  names the new person.
- **Remember a person by `subject`**, show `username` (`null` when the gateway
  named none). Never fill in a name from the browser, the operating system
  account or the Environment's Assigned User.
- **Finer roles are the Module's.** Approvers, technicians and the like live in
  the Module's own data, keyed by `subject`. Lazurio keeps only the two
  application roles, Application Admin and Application User.
- **Its boundary in an Environment is the Environment.** A process on the
  Environment that reaches the App's loopback port could send anything, as it
  could read the App's data. The statement holds against visitors who have only
  the App, not against the Environment's operator. Do not forward it to a
  sibling or another service.
- **On an Application host it is the socket.** The App listens on the unix
  socket the runtime names (`serveOptions`), which the Application host lets
  only the gateway reach, so another account on the server cannot connect and
  send a person's statement. In production nothing from inside the server is the
  App's Admin, and a sibling Module comes as a `service`.
- **Transport is not the contract.** `GATEWAY_HEADERS` names the headers the
  gateway uses today so that a Module's own tests can build requests; read them
  only through `appAccess`.

**Proof through the real gateway.** `bun proof/gateway.ts <Machines checkout>`
renders the Lazurio workspace gateway from a Machines checkout, runs it with
Caddy in front of a TypeScript App and a Python App and checks every Host form
a client can send: the App's hostname as is, in upper case, with `:443` or
another port (the gateway's statement counts: `environment`/`admin` with a
person, `unknown` without one, nothing without a session) and with a trailing
dot (refused by the gateway itself). A client's forged statement never counts
and no request through the gateway is `local`. It needs Caddy, OpenSSL and uv,
so it is not part of `bun test`.

Python: `app_access(headers, "app")` takes the request headers as a mapping
(matched case-insensitively; a repeated header reads as none) and returns
`AppAccess(entry, app_role, person, source, reason)` with
`AppPerson(subject, username)` or `None`, by the same rules; `app_role` takes
the same values, `"admin"` for the Application Admin and `"user"` for the
Application User. The view preview is `AppAccess(..., preview="user")` by the same rule
(`VIEW_PREVIEW_COOKIE`).

## Tools for agents

An App defines its tools once, on its server, and offers them through two
transports over the same handler (Module Standard, "Agents in the App"):

- `/mcp`: a stateless MCP server (Streamable HTTP, JSON answers, POST only, no
  batches, body bounded to 64 KiB) behind the Application host's gateway, which
  admits a Lazurio Auth Bearer token with the application's role;
- the page: `GET /api/agent-tools` lists the tools for the person who has the
  page open and `POST /api/agent-tools/<name>` calls one with the page's own
  session (only from the App's own origin). `@lazurio/module-kit/webmcp`
  registers them as WebMCP tools, so an agent with the App open in the
  Environment browser calls them directly.

Both read who came only through `appAccess`, list only the tools the role and
the writer mode allow, and refuse with the same codes. Every registry also
answers `get_app_context`: module, version, data generation, `production` or
`environment`, entry, role and whether the caller may change data now.

```ts
import { z } from "zod";
import { createToolRegistry, defineTool } from "@lazurio/module-kit/tools";

const FindInput = z.strictObject({ query: z.string().max(200) });

const registry = createToolRegistry({
  app: { module: "revisions", version: "1.4.0", dataGeneration: "v3" },
  tools: [
    defineTool({
      name: "find_revisions",
      description: "Najde revize podle čísla, zákazníka nebo adresy.",
      input: FindInput,
      inputSchema: z.toJSONSchema(FindInput, { io: "input" }),
      minRole: "user",
      effect: "read",
      untrustedContent: true,
      // The same domain service the interface calls, never the data files.
      run: async ({ query }, { access }) => ({
        ok: true,
        data: { items: await revisions.find(query, access) },
      }),
    }),
  ],
});

Bun.serve({
  hostname: host,
  port,
  fetch: withHealth(async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/mcp") return registry.handleMcp(request);
    return (await registry.handlePage(request)) ?? app(request);
  }),
});
```

On the page:

```ts
import { registerAgentTools } from "@lazurio/module-kit/webmcp";

const tools = await registerAgentTools({
  // View tools of the page never change data.
  viewTools: [{ name: "open_revision", description: "Otevře revizi.",
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
    execute: ({ id }) => router.open(id) }],
});
// After a sign-in or a role change: await tools.refresh();
```

**May the page write now** (Lazurio Module Standard, the App contract, point
7). The page asks the same question an agent asks, through
`get_app_context` from its own origin, so the App needs no endpoint of its
own for it:

```ts
import { readAppMode } from "@lazurio/module-kit/webmcp";

const mode = await readAppMode(); // { known, canWrite, deployment, appRole }
if (!mode.known) {
  // No answer (the server is away, the session ended): keep reading, hide
  // saving, sending and drafts, and say so with a way to try again.
  showNotice("Teď nejde ověřit, jestli můžete upravovat. Zkusit znovu?", retry);
} else if (!mode.canWrite) {
  // A read-only copy: reading only, without saving, sending or drafts.
  showReadOnly();
}
```

Until the answer comes, `UNKNOWN_APP_MODE` holds: edits stay hidden and the
page claims nothing. `readAppMode` never throws. Whatever the page shows, the
server still refuses a write in a read-only copy (`data_read_only`).

**Effects** (Lazurio Module Standard, "Effects and publication"; decision D1
of LZD-0037). `read` changes nothing (finding, reading, computing, producing a
file such as a PDF) and is offered in the read-only mode as well. `prepare`
changes no shared data and prepares a step a person completes in the
interface. `write` is a draft: a reversible change that publishes nothing, which
an agent makes on its own. `publish` is a publication: an irreversible step or
one others see (an approval, a signature, a sending, a deletion, a movement of
money, the publication of a draft or of data to everyone). An agent calls it
on the person's "Publikuj". That word is an agreement between the person and
the agent, not a mechanism the App checks (the Owner, 2026-11-22), so **a
production application offers its publications to agents** as a development
version does, on `/mcp` and on the page. A publication is a tool of its own,
never a mode of a draft tool, and the registry gives it `destructiveHint: true`
itself. A draft and a publication are offered only while `dataWriter` allows
writing (`LAZURIO_RUNTIME_DATA_WRITER=true`; unset, never in a runtime that
states `LAZURIO_RUNTIME_DEPLOYMENT=production`, else only to a local or
Environment entry). The App records who published and which way with the
change itself: the person is `context.access.person.subject` and the way is
`context.channel` (`mcp` or `webmcp`), as the Standard's "Author and channel"
says; the registry's audit line names them too, with the effect.
`AGENT_PUBLICATION_IN_PRODUCTION` is `true` and deprecated. A 0.4 declaration
of a publication (`effect: "write"` with `publishesData: true`, or
`publicationConsent`) is refused at registration.

**Answers and refusals.** A tool returns `{ ok: true, data, files? }` or
`{ ok: false, reason, message, current_revision?, details? }` and never throws
for an expected outcome. The common reasons are `identity_unavailable`,
`forbidden`, `unknown_tool`, `invalid_input`, `not_found`, `record_changed`
(with `current_revision`), `data_read_only`, `unavailable` and
`internal_error`; a Module adds domain reasons of its own. On `/mcp` a refusal
is a tool result with `isError` and `structuredContent`; a file is an embedded
resource. Every call writes one audit line (when, channel, tool, effect,
entry, subject, role, outcome, duration), never the input or the answer.

**A write outside the tools** (the App contract, point 6). A write the
page makes through the App's own API is recorded the same way with
`recordWrite(access, { action, outcome, durationMs? })`: one `data-write` line
with when, who (`subject`, role), what the App did in its own words and how
it ended (`ok` or the refusal's reason), never the data. By default each line
goes to stdout as JSON, which the Application host's journal keeps for as long
as it keeps the App's log. A request the gateway refuses never reaches the
App, so it is not in this record.

```ts
import { appAccess } from "@lazurio/module-kit";
import { dataWriter, recordWrite } from "@lazurio/module-kit/tools";

const access = appAccess(request);
if (!dataWriter(access)) {
  recordWrite(access, { action: "save_offer", outcome: "data_read_only" });
  return Response.json({ reason: "data_read_only" }, { status: 409 });
}
await saveOffer(input);
recordWrite(access, { action: "save_offer", outcome: "ok" });
```

**A data layer that decides by the method.** Every tool call is a `POST`.
An App whose data layer chooses a read or a write path by the HTTP method asks
`registry.effectOf(request)` instead: the named tool's effect for `tools/call`
and page calls, `read` for other MCP methods and the manifest, and `null`
(treat as a write) for any other path or anything it cannot tell. It reads a copy, so the request stays
readable.

**Tests.** `@lazurio/module-kit/tools/testing` builds requests as the gateway
states them (`gatewayRequest`, `hostedEnvironment`, `localEnvironment`) and
calls the registry (`mcpCall`, `mcpToolNames`, `mcpTools`, `mcpTool`,
`pageTool`), so a Module tests the list per role, the refusal without a role,
writes in the read-only mode, `record_changed` on both transports, and that
each publication is listed with `destructiveHint: true` (`mcpTools`). For the
App contract's point 8, build the registry twice, with
`hostedEnvironment({ writer: true })` and with `readOnlyEnvironment()`:
`toolsByRole(registry)` returns what an Application User and an Application
Admin see on `/mcp` and on the page (`pageToolNames`), and
`writeRefusals(registry, tool, input)` calls a writing tool on both paths and
returns each refusal's reason, `data_read_only` in a copy.

## Dolt for an `app/v4` data port

`@lazurio/module-kit/dolt` holds what every `app/v4` Module's data port
(`app/v4/src/data/store.ts`) does the same way over Dolt
([Module database contract](https://github.com/Lazurio/LazurioPlatform/blob/main/docs/module-databases.md)
§5 and §7; the Module Standard's "Effects and publication"). The port itself,
its tables and queries, stays the Module's. It has no dependency: it takes any
connection with `query(sql, params)`, such as a `mysql2/promise` connection
opened with `database()`.

| Export | What it gives |
| --- | --- |
| `doltDraftBranch({ subject })`, `doltDraftBranch({ environment })` | `draft/<subject>` in production, `draft/<Environment>` in the synthetic database |
| `doltBranchDatabase(database, branch)` | `<database>/<branch>`, the database name of a pool held on one branch; throws `invalid_branch` for a name that could leave it |
| `doltAttribution(identity, target)` | the `--author` and trailers of a change: a person is the author with `Lazurio-Subject` and `Lazurio-Channel`; a service adds `Lazurio-Service`, a release `Lazurio-Release`; an Environment without a person only in the `synthetic` target, otherwise `identity_unavailable` |
| `doltCommit(connection, identity, target, summary)`, `doltCommitCall(…)` | the `DOLT_COMMIT` of a save on the connection's branch, values as parameters, a one-line summary |
| `doltPublish(connection, draft, identity, target, summary)` | the publication: `DOLT_MERGE --no-ff` of the draft into `main` with the publisher; a conflict is `record_changed` and `main` stays |
| `newRevision()` | a new random revision for a record, unique per write |

`test/dolt.integration.test.ts` runs these against a `dolt sql-server` of the pinned Dolt 2.6.2 when `DOLT_BIN` names it, as CI does after checking the release's digest.

## Bun.serve

```ts
import { onShutdown, serveOptions, withHealth } from "@lazurio/module-kit";

let ready = false;

// A unix socket on an Application host, host and port in an Environment.
const server = Bun.serve({
  ...serveOptions("app"),
  fetch: withHealth(() => new Response("hello"), "/healthz", () => ready),
});
ready = true;

onShutdown(async () => {
  await server.stop();
});
```

The `/healthz` path must match `lazurio.runtime.listeners[].health`.

## Vite

`vite build` has no listener, so read it only when serving:

```ts
// vite.config.ts
import { viteServerOptions } from "@lazurio/module-kit";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
  ...(command === "serve" ? { server: viteServerOptions("app") } : {}),
}));
```

**The DEV frame.** A Module's app on its dev server (DEV: the worktree on
localhost in the Environment's browser) wears a blue dashed frame with the
label DEV (decision 0249, addendum of 2026-11-22). Lazurio's
`<lazurio-buddy>` element from the shell script draws it (the one element of
Buddy and the frame); module-kit draws nothing of its own.

```ts
import { viteDevFramePlugin } from "@lazurio/module-kit";

plugins: [react(), viteDevFramePlugin({ lang: "cs" })];
```

An App whose development run bundles its page with Bun (`Bun.serve` with an
HTML import, as the templates do) uses `bunDevFramePlugin` instead, registered
in its `bunfig.toml` (`[serve.static] plugins = ["./dev-frame.ts"]`,
`dev-frame.ts` being `export default bunDevFramePlugin({ lang: "cs" })`).

Both insert only in a DEV run: the agent that starts the Module's app from a
worktree sets `LAZURIO_RUNTIME_SHELL_SCRIPT` to the address of the shell
script the Launchpad serves on the Environment's loopback (the Environment's
manual names it), and Lazurio removes the variable from every run it starts
itself. STAGING and PROD therefore never get the frame, also from a shared
`vite.config.ts` or `bunfig.toml`. A Module can leave the plugin out; the
frame marks DEV, it does not enforce it.

## Astro

Astro also evaluates `server` during `astro build`, so read it only for
`astro dev`:

```ts
// astro.config.ts
import { astroServerOptions } from "@lazurio/module-kit";
import { defineConfig } from "astro/config";

const dev = process.argv.includes("dev");

export default defineConfig({
  ...(dev ? { server: astroServerOptions("app") } : {}),
});
```

## Python

The `python/` directory holds `lazurio-module-kit`, the same `listener`,
`endpoint`, `deployment`, `health` and `app_access` semantics for a Python
Module (`uv` + `pyproject.toml`), including the unix socket, the `service`
entry and no Admin from inside the server in production:

```sh
uv add "lazurio-module-kit @ git+https://github.com/Lazurio/module-kit@v0.11.0#subdirectory=python"
```

```python
import asyncio
import sys

from lazurio_module_kit import ModuleKitError, health, listener

try:
    app = listener("app")  # Listener(host, port, external_origin)
except ModuleKitError as error:
    print(error, file=sys.stderr)
    sys.exit(2)

check = health(lambda: True)
response = asyncio.run(check())  # HealthResponse(status, body, content_type)
```

`health` is framework-neutral: it returns the status, JSON body and content
type, and your server writes them. On an Application host `endpoint("app")`
names the unix socket to listen on (for example `uvicorn.run(app, uds=...)`).

## Development

```sh
bun install
bun run check   # tsc --noEmit + biome check
bun test

cd python
uv sync --frozen
uv run ruff check . && uv run pyright && uv run pytest
```

## License

MIT, Copyright (c) 2026 Lazurio.
