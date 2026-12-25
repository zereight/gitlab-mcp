/**
 * DNS rebinding protection for the Streamable HTTP endpoint: /mcp accepts loopback Host and
 * Origin headers, the bind address, MCP_SERVER_URL, and the MCP_ALLOWED_HOSTS and
 * MCP_ALLOWED_ORIGINS entries.
 */
import type { NextFunction, Request, Response } from "express";
import { getConfig, HOST, MCP_SERVER_URL, PORT } from "../config.js";
import { toAllowedMcpHost, toAllowedMcpOrigin } from "../utils/url.js";

function formatHostWithPort(host: string, port: number): string | null {
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!normalized || normalized === "0.0.0.0" || normalized === "::") return null;
  if (normalized.includes(":")) return `[${normalized}]:${port}`;
  return `${normalized}:${port}`;
}

// Loopback hosts are allowed on any port: DNS rebinding requires the browser
// to send the attacker's hostname, and Docker port mapping (-p 3333:3002)
// makes the external port unknowable to the server.
function isLoopbackMcpHost(host: string): boolean {
  try {
    const hostname = new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, "");
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
  } catch {
    return false;
  }
}

function isLoopbackMcpOrigin(origin: string): boolean {
  try {
    return isLoopbackMcpHost(new URL(origin).host);
  } catch {
    return false;
  }
}

function getMcpDnsRebindingProtection() {
  const allowedHosts = new Set<string>();
  const allowedOrigins = new Set<string>();
  const addHost = (value: string | null | undefined) => {
    const host = value ? toAllowedMcpHost(value) : null;
    if (host) allowedHosts.add(host);
  };
  const addOrigin = (value: string | null | undefined) => {
    const origin = value ? toAllowedMcpOrigin(value) : null;
    if (origin) allowedOrigins.add(origin);
  };

  const bindHostWithPort = formatHostWithPort(HOST, PORT);
  addHost(bindHostWithPort);
  if (bindHostWithPort) addOrigin(`http://${bindHostWithPort}`);

  if (MCP_SERVER_URL) {
    addHost(MCP_SERVER_URL);
    addOrigin(MCP_SERVER_URL);
  }

  for (const host of (getConfig("mcp-allowed-hosts", "MCP_ALLOWED_HOSTS") || "").split(",")) {
    addHost(host);
  }
  for (const origin of (getConfig("mcp-allowed-origins", "MCP_ALLOWED_ORIGINS") || "").split(",")) {
    addOrigin(origin);
  }

  return {
    allowedHosts: [...allowedHosts],
    allowedOrigins: [...allowedOrigins],
  };
}

const MCP_DNS_REBINDING_PROTECTION = getMcpDnsRebindingProtection();

export function requireMcpHostAndOrigin(req: Request, res: Response, next: NextFunction): void {
  const host = toAllowedMcpHost(req.headers.host || "");
  if (
    !host ||
    (!isLoopbackMcpHost(host) && !MCP_DNS_REBINDING_PROTECTION.allowedHosts.includes(host))
  ) {
    res.status(403).json({
      error: "Host header is not allowed",
      hint: "Set MCP_SERVER_URL or MCP_ALLOWED_HOSTS for non-loopback /mcp hosts.",
    });
    return;
  }

  const originHeader = req.headers.origin;
  if (originHeader) {
    const origin = toAllowedMcpOrigin(Array.isArray(originHeader) ? originHeader[0] : originHeader);
    if (
      !origin ||
      (!isLoopbackMcpOrigin(origin) &&
        !MCP_DNS_REBINDING_PROTECTION.allowedOrigins.includes(origin))
    ) {
      res.status(403).json({
        error: "Origin header is not allowed",
        hint: "Set MCP_SERVER_URL or MCP_ALLOWED_ORIGINS for non-loopback browser origins.",
      });
      return;
    }
  }

  next();
}
