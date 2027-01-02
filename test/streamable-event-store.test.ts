import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { McpServer } from "@modelcontextprotocol/server";
import { decodeEventId } from "mcp-session-map";
import { loadRemoteHttpStack } from "../server/remote-http-stack.js";

describe("Stateful Streamable HTTP session eventStore", () => {
  it("preserves monotonic sequence numbers across payload expiry and resolves getStreamIdForEventId", async () => {
    const { createSessionEventStore } = await loadRemoteHttpStack();
    let clock = 1_000;
    const storeA = createSessionEventStore({ defaultTtlMs: 5_000, now: () => clock });
    const storeB = createSessionEventStore({ defaultTtlMs: 5_000, now: () => clock });

    const id1 = await storeA.storeEvent("stream-1", {
      jsonrpc: "2.0",
      method: "notifications/message",
      params: { step: 1 },
    });
    assert.equal(await storeA.getStreamIdForEventId(id1), "stream-1");
    assert.equal(await storeB.getStreamIdForEventId(id1), undefined);
    assert.equal(decodeEventId(id1).seq, 1);

    // Advance clock past TTL so buffered event 1 payload expires, but stream sequence state remains monotonic
    clock += 10_000;
    const id2 = await storeA.storeEvent("stream-1", {
      jsonrpc: "2.0",
      method: "notifications/message",
      params: { step: 2 },
    });
    assert.equal(decodeEventId(id2).seq, 2);

    const replayed: Array<{ id: string; step: unknown }> = [];
    const replayedStream = await storeA.replayEventsAfter(id1, {
      send: async (eventId, msg) => {
        replayed.push({ id: eventId, step: (msg.params as { step?: unknown })?.step });
      },
    });
    assert.equal(replayedStream, "stream-1");
    assert.deepEqual(replayed, [{ id: id2, step: 2 }]);
  });

  it("enforces session-wide event/byte budgets and prunes empty request-stream buckets", async () => {
    const { createSessionEventStore } = await loadRemoteHttpStack();
    const store = createSessionEventStore({
      maxTotalEvents: 4,
      maxTotalBytes: 2_048,
      maxRetainedStreams: 8,
    });

    const ids: string[] = [];
    for (let i = 1; i <= 20; i++) {
      const id = await store.storeEvent(`post-stream-${i}`, {
        jsonrpc: "2.0",
        method: "notifications/message",
        params: { idx: i, pad: "x".repeat(120) },
      });
      ids.push(id);
    }

    // Oldest empty request-stream buckets beyond maxRetainedStreams (8) are pruned
    assert.equal(await store.getStreamIdForEventId(ids[0]), undefined);
    // Latest 4 streams remain within budget and resolvable
    assert.equal(await store.getStreamIdForEventId(ids[19]), "post-stream-20");
  });

  it("exercises end-to-end SSE replay over NodeStreamableHTTPServerTransport and returns 409 on active-stream conflict", async () => {
    const { StreamableHTTPServerTransport, createSessionEventStore } = await loadRemoteHttpStack();
    const eventStore = createSessionEventStore();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      eventStore,
    });

    const mcpServer = new McpServer(
      { name: "replay-test", version: "1.0.0" },
      { capabilities: { logging: {} } }
    );
    await mcpServer.connect(transport);

    const httpServer = http.createServer((req, res) => {
      if (req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const parsed = chunks.length
            ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
            : undefined;
          void transport.handleRequest(req, res, parsed);
        });
      } else {
        void transport.handleRequest(req, res);
      }
    });

    await new Promise<void>(resolve => httpServer.listen(0, "127.0.0.1", resolve));
    const port = (httpServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}/mcp`;

    const abortFirst = new AbortController();
    const abortSecond = new AbortController();
    const firstTimer = setTimeout(() => abortFirst.abort(new Error("first SSE read timed out")), 5_000);
    let secondTimer: ReturnType<typeof setTimeout> | undefined;

    try {
      // 1. Initialize stateful session
      const initRes = await fetch(baseUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "test", version: "1.0.0" },
          },
        }),
      });
      const initTxt = await initRes.text(); assert.equal(initRes.status, 200, `init failed: ${initTxt}`);
      const sessionId = initRes.headers.get("mcp-session-id");
      assert.ok(sessionId);

      // 2. Open standalone GET SSE stream and capture first server notification event ID
      const firstGet = await fetch(baseUrl, {
        method: "GET",
        headers: {
          accept: "text/event-stream",
          "mcp-session-id": sessionId,
        },
        signal: abortFirst.signal,
      });
      assert.equal(firstGet.status, 200);
      assert.ok(firstGet.body);
      const reader1 = firstGet.body.getReader();
      const decoder = new TextDecoder();

      await mcpServer.server.sendLoggingMessage({ level: "info", data: "event-one" });

      let buf1 = "";
      let firstEventId: string | undefined;
      while (!firstEventId) {
        const { value, done } = await reader1.read();
        if (done) break;
        buf1 += decoder.decode(value, { stream: true });
        const idLine = buf1
          .split("\n")
          .map(l => l.trim())
          .find(
            l => l.startsWith("id:") && l.slice(3).trim().length > 0 && buf1.includes("event-one")
          );
        if (idLine) {
          const frames = buf1.split("\n\n");
          for (const frame of frames) {
            if (frame.includes("event-one")) {
              const m = frame.match(/^id:\s*(\S+)/m);
              if (m) firstEventId = m[1];
            }
          }
        }
      }
      assert.ok(firstEventId, `Expected SSE event ID in frame, got: ${buf1}`);

      // 3. While first GET stream is still active, a second GET with Last-Event-ID must be rejected 409
      const conflictRes = await fetch(baseUrl, {
        method: "GET",
        headers: {
          accept: "text/event-stream",
          "mcp-session-id": sessionId,
          "last-event-id": firstEventId,
        },
      });
      assert.equal(conflictRes.status, 409);
      await conflictRes.text();

      // 4. Emit a second notification, disconnect the first GET stream, then reconnect with Last-Event-ID
      await mcpServer.server.sendLoggingMessage({ level: "info", data: "event-two" });
      await new Promise(r => setTimeout(r, 30));
      abortFirst.abort();
      await reader1.cancel().catch(() => undefined);
      await new Promise(r => setTimeout(r, 30));

      secondTimer = setTimeout(() => abortSecond.abort(new Error("replay SSE read timed out")), 5_000);
      const replayGet = await fetch(baseUrl, {
        method: "GET",
        headers: {
          accept: "text/event-stream",
          "mcp-session-id": sessionId,
          "last-event-id": firstEventId,
        },
        signal: abortSecond.signal,
      });
      assert.equal(replayGet.status, 200);
      assert.ok(replayGet.body);
      const reader2 = replayGet.body.getReader();

      let replayBuf = "";
      while (!replayBuf.includes("event-two")) {
        const { value, done } = await reader2.read();
        if (done) break;
        replayBuf += decoder.decode(value, { stream: true });
      }
      assert.ok(replayBuf.includes("event-two"), `Expected replayed event-two, got: ${replayBuf}`);
      abortSecond.abort();
      await reader2.cancel().catch(() => undefined);
    } finally {
      clearTimeout(firstTimer);
      if (secondTimer) clearTimeout(secondTimer);
      abortFirst.abort();
      abortSecond.abort();
      await transport.close().catch(() => {});
      await mcpServer.close().catch(() => {});
      await new Promise<void>(resolve => httpServer.close(() => resolve()));
    }
  });
});
