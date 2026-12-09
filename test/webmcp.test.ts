import { describe, expect, test } from "bun:test";
import { createToolRegistry, defineTool } from "../src/tools.ts";
import {
  type GatewayCaller,
  gatewayRequest,
  hostedEnvironment,
  TEST_ORIGIN,
} from "../src/tools-testing.ts";
import {
  type ModelContextLike,
  readAppMode,
  registerAgentTools,
  UNKNOWN_APP_MODE,
  type WebMcpTool,
} from "../src/webmcp.ts";

const anyObject = {
  "~standard": {
    version: 1 as const,
    vendor: "test",
    validate: (value: unknown) => ({ value: value as Record<string, unknown> }),
  },
};

function makeRegistry(writer: boolean) {
  return createToolRegistry({
    app: { module: "records", version: "1.0.0", dataGeneration: "v3" },
    env: hostedEnvironment({ writer }),
    audit: () => {},
    tools: [
      defineTool({
        name: "find_records",
        description: "Najde záznamy.",
        input: anyObject,
        inputSchema: { type: "object" },
        minRole: "user",
        effect: "read",
        untrustedContent: true,
        run: (input, context) => ({
          ok: true,
          data: { input, channel: context.channel },
        }),
      }),
      defineTool({
        name: "save_record_draft",
        description: "Uloží koncept.",
        input: anyObject,
        inputSchema: { type: "object" },
        minRole: "user",
        effect: "write",
        publishesData: false,
        run: () => ({ ok: true, data: { saved: true } }),
      }),
    ],
  });
}

/** A fetch that sends the page's requests through the gateway to a registry. */
function pageFetch(
  registry: ReturnType<typeof makeRegistry>,
  caller: GatewayCaller,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const path = typeof input === "string" ? input : input.toString();
    const body = init?.body === undefined ? undefined : String(init.body);
    const request = gatewayRequest(path, {
      caller,
      method: init?.method ?? "GET",
      origin: init?.method === "POST" ? TEST_ORIGIN : null,
      ...(body === undefined ? {} : { body }),
    });
    return (
      (await registry.handlePage(request)) ??
      new Response("not found", { status: 404 })
    );
  }) as typeof fetch;
}

function fakeContext() {
  const tools = new Map<string, WebMcpTool>();
  const context: ModelContextLike = {
    registerTool(tool, options) {
      tools.set(tool.name, tool);
      options?.signal?.addEventListener("abort", () => tools.delete(tool.name));
    },
  };
  return { tools, context };
}

describe("registerAgentTools", () => {
  test("registers the server's tools for this person and calls the server", async () => {
    const { tools, context } = fakeContext();
    const agentTools = await registerAgentTools({
      modelContext: context,
      fetch: pageFetch(makeRegistry(true), { role: "user" }),
    });
    expect([...agentTools.registered].sort()).toEqual([
      "find_records",
      "get_app_context",
      "save_record_draft",
    ]);
    expect(tools.get("find_records")?.annotations).toEqual({
      readOnlyHint: true,
      untrustedContentHint: true,
    });
    const answer = await tools.get("find_records")?.execute({ query: "R" });
    expect(answer).toEqual({
      ok: true,
      data: { input: { query: "R" }, channel: "webmcp" },
    });
  });

  test("in read-only mode the page offers no write tool", async () => {
    const { tools, context } = fakeContext();
    await registerAgentTools({
      modelContext: context,
      fetch: pageFetch(makeRegistry(false), { role: "admin" }),
    });
    expect(tools.has("save_record_draft")).toBe(false);
    expect(tools.has("find_records")).toBe(true);
  });

  test("without a stated person the page registers no server tool", async () => {
    const { tools, context } = fakeContext();
    await registerAgentTools({
      modelContext: context,
      fetch: pageFetch(makeRegistry(true), { role: "none" }),
      viewTools: [
        {
          name: "open_record",
          description: "Otevře záznam.",
          inputSchema: { type: "object" },
          execute: () => ({ ok: true }),
        },
      ],
    });
    expect([...tools.keys()]).toEqual(["open_record"]);
  });

  test("a view tool never shadows a server tool and its failure is an answer", async () => {
    const { tools, context } = fakeContext();
    await registerAgentTools({
      modelContext: context,
      fetch: pageFetch(makeRegistry(true), { role: "user" }),
      viewTools: [
        {
          name: "find_records",
          description: "Stínová verze.",
          inputSchema: { type: "object" },
          execute: () => ({ shadow: true }),
        },
        {
          name: "open_record",
          description: "Otevře záznam.",
          inputSchema: { type: "object" },
          execute: () => {
            throw new Error("boom");
          },
        },
      ],
    });
    expect(tools.get("find_records")?.description).toBe("Najde záznamy.");
    expect(await tools.get("open_record")?.execute({})).toEqual({
      ok: false,
      reason: "internal_error",
      message: "The view tool failed.",
    });
  });

  test("refresh follows a change of role, unregister removes everything", async () => {
    const { tools, context } = fakeContext();
    let caller: GatewayCaller = { role: "none" };
    const registry = makeRegistry(true);
    const agentTools = await registerAgentTools({
      modelContext: context,
      fetch: ((input: string | URL | Request, init?: RequestInit) =>
        pageFetch(registry, caller)(input, init)) as typeof fetch,
    });
    expect(tools.size).toBe(0);
    caller = { role: "user" };
    await agentTools.refresh();
    expect(tools.has("find_records")).toBe(true);
    agentTools.unregister();
    expect(tools.size).toBe(0);
    expect(agentTools.registered).toEqual([]);
  });

  test("two refreshes at once register each name once, as a browser requires", async () => {
    const names: string[] = [];
    const active = new Set<string>();
    const context: ModelContextLike = {
      registerTool(tool, options) {
        // As a browser: a second registration of an active name is refused.
        if (active.has(tool.name)) throw new Error(`duplicate ${tool.name}`);
        active.add(tool.name);
        names.push(tool.name);
        options?.signal?.addEventListener("abort", () =>
          active.delete(tool.name),
        );
      },
    };
    const registry = makeRegistry(true);
    const slow = (async (input: string | URL | Request, init?: RequestInit) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return pageFetch(registry, { role: "user" })(input, init);
    }) as typeof fetch;
    const agentTools = await registerAgentTools({
      modelContext: context,
      fetch: slow,
    });
    await Promise.all([agentTools.refresh(), agentTools.refresh()]);
    expect([...active].sort()).toEqual([
      "find_records",
      "get_app_context",
      "save_record_draft",
    ]);
    expect([...agentTools.registered].sort()).toEqual([...active].sort());
  });

  test("an unregister during a refresh leaves nothing registered", async () => {
    const { tools, context } = fakeContext();
    const registry = makeRegistry(true);
    const slow = (async (input: string | URL | Request, init?: RequestInit) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return pageFetch(registry, { role: "user" })(input, init);
    }) as typeof fetch;
    const agentTools = await registerAgentTools({
      modelContext: context,
      fetch: slow,
    });
    const pending = agentTools.refresh();
    agentTools.unregister();
    await pending;
    expect(tools.size).toBe(0);
    expect(agentTools.registered).toEqual([]);
  });

  test("without the WebMCP API nothing happens and nothing throws", async () => {
    const agentTools = await registerAgentTools({
      modelContext: null,
      fetch: (() => {
        throw new Error("must not be called");
      }) as unknown as typeof fetch,
    });
    expect(agentTools.registered).toEqual([]);
  });

  test("a non-JSON answer becomes an unavailable refusal", async () => {
    const { tools, context } = fakeContext();
    await registerAgentTools({
      modelContext: context,
      fetch: (async (_input: string | URL | Request, init?: RequestInit) =>
        init?.method === "POST"
          ? new Response("<html>", { status: 502 })
          : Response.json({
              tools: [
                {
                  name: "find_records",
                  description: "x",
                  inputSchema: {},
                  effect: "read",
                  annotations: {
                    readOnlyHint: true,
                    destructiveHint: false,
                    idempotentHint: true,
                    openWorldHint: false,
                    untrustedContentHint: false,
                  },
                },
              ],
            })) as typeof fetch,
    });
    expect(await tools.get("find_records")?.execute({})).toEqual({
      ok: false,
      reason: "unavailable",
      message: "The App answered HTTP 502.",
    });
  });
});

describe("readAppMode", () => {
  test("the writer says it may write, the read-only copy says it may not, with the role", async () => {
    expect(
      await readAppMode({
        fetch: pageFetch(makeRegistry(true), { role: "user" }),
      }),
    ).toEqual({
      known: true,
      canWrite: true,
      deployment: "production",
      appRole: "user",
    });
    expect(
      await readAppMode({
        fetch: pageFetch(makeRegistry(false), { role: "admin" }),
      }),
    ).toEqual({
      known: true,
      canWrite: false,
      deployment: "production",
      appRole: "admin",
    });
  });

  test("no answer, a refusal or a broken answer is unknown and read only, never a throw", async () => {
    // The gateway states nobody: the registry refuses with 403.
    expect(
      await readAppMode({
        fetch: pageFetch(makeRegistry(true), { role: "none" }),
      }),
    ).toBe(UNKNOWN_APP_MODE);
    const failing = (async () => {
      throw new TypeError("network down");
    }) as unknown as typeof fetch;
    expect(await readAppMode({ fetch: failing })).toBe(UNKNOWN_APP_MODE);
    const html = (async () =>
      new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    expect(await readAppMode({ fetch: html })).toBe(UNKNOWN_APP_MODE);
    const noFlag = (async () =>
      Response.json({
        ok: true,
        data: { module: "records" },
      })) as unknown as typeof fetch;
    expect(await readAppMode({ fetch: noFlag })).toBe(UNKNOWN_APP_MODE);
    expect(UNKNOWN_APP_MODE).toEqual({
      known: false,
      canWrite: false,
      deployment: null,
      appRole: null,
    });
  });

  test("it calls get_app_context once on the page endpoint, as the page's own POST", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const spy = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        ...(init === undefined ? {} : { init }),
      });
      return Response.json({
        ok: true,
        data: { can_write: true, deployment: "environment", app_role: null },
      });
    }) as typeof fetch;
    expect(await readAppMode({ fetch: spy, endpoint: "/tools/" })).toEqual({
      known: true,
      canWrite: true,
      deployment: "environment",
      appRole: null,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/tools/get_app_context");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.credentials).toBe("same-origin");
  });
});
