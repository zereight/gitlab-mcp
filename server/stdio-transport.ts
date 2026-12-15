import { PassThrough } from "node:stream";
import {
  isJSONRPCNotification,
  isJSONRPCRequest,
  isJSONRPCResponse,
} from "@modelcontextprotocol/server";
import type { JSONRPCMessage, RequestId } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import type { TransportDeps } from "./transport-shared.js";

/**
 * Start server with stdio transport
 */
export async function startStdioServer(deps: TransportDeps): Promise<void> {
  const { createServer, logger, clientPool } = deps;
  const serverInstance = createServer();
  // SDK v2 closes the transport as soon as stdin ends and drops requests still
  // running, so `echo '<request>' | mcp-gitlab` would get no answer. SDK v1
  // answered them first. Hold stdin's end back until every request is answered.
  const input = new PassThrough();
  const transport = new StdioServerTransport(input, process.stdout);
  transport.onclose = () => {
    logger.info("Stdio transport closed, releasing client pool");
    clientPool.closeAll();
  };
  await serverInstance.connect(transport);

  const unanswered = new Set<RequestId>();
  let stdinEnded = false;
  const endInputWhenAnswered = () => {
    if (stdinEnded && unanswered.size === 0) input.end();
  };
  const settle = (id: RequestId) => {
    unanswered.delete(id);
    endInputWhenAnswered();
  };

  const deliver = transport.onmessage;
  transport.onmessage = (message: JSONRPCMessage) => {
    if (isJSONRPCRequest(message)) {
      unanswered.add(message.id);
    } else if (isJSONRPCNotification(message) && message.method === "notifications/cancelled") {
      const id = (message.params as { requestId?: RequestId } | undefined)?.requestId;
      if (id !== undefined) settle(id);
    }
    deliver?.(message);
  };
  const send = transport.send.bind(transport);
  transport.send = async (message: JSONRPCMessage) => {
    try {
      return await send(message);
    } finally {
      if (isJSONRPCResponse(message) && message.id !== undefined) settle(message.id);
    }
  };

  // Start reading only now, so no message reaches the transport before the wrapper above.
  process.stdin.pipe(input, { end: false });
  const onStdinEnd = () => {
    stdinEnded = true;
    endInputWhenAnswered();
  };
  process.stdin.once("end", onStdinEnd);
  process.stdin.once("close", onStdinEnd);
}
