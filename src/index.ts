import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Env } from "./portal.ts";
import { registerTools } from "./tools.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, Last-Event-ID, Mcp-Protocol-Version",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, Mcp-Protocol-Version",
  "Cache-Control": "no-store",
};

function authorized(request: Request, token?: string): boolean {
  const value = /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token || !value) return false;
  const encoder = new TextEncoder();
  const supplied = encoder.encode(value);
  const expected = encoder.encode(token);
  return supplied.length === expected.length && crypto.subtle.timingSafeEqual(supplied, expected);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/" || path === "/health") {
      return Response.json({ status: "ok", service: "rgsu-mcp" }, { headers: cors });
    }
    if (path !== "/mcp") return new Response(null, { status: 404, headers: cors });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (!authorized(request, env.MCP_AUTH_TOKEN)) {
      return Response.json({ error: "unauthorized" }, { status: 401, headers: { ...cors, "WWW-Authenticate": "Bearer" } });
    }
    const server = new McpServer({ name: "rgsu-mcp", version: "0.1.0" });
    registerTools(server, env);
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(cors)) headers.set(key, value);
    return new Response(response.body, { status: response.status, headers });
  },
} satisfies ExportedHandler<Env>;
