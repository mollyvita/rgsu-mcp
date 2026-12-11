const relayKey = "active-relay-url";

export function validRelayOrigin(input: unknown): string | undefined {
  if (typeof input !== "string" || input.length > 512) return;
  try {
    const url = new URL(input);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
        url.pathname === "/" && !url.search && !url.hash && /\.[a-z][a-z\d-]*$/i.test(url.hostname)) {
      return url.origin;
    }
  } catch {
    return;
  }
}

export async function activeRelayUrl(kv?: KVNamespace, fallback?: string): Promise<string | undefined> {
  try {
    return (await kv?.get(relayKey)) ?? fallback;
  } catch (error) {
    if (fallback) return fallback;
    throw error;
  }
}

export async function registerRelay(request: Request, kv?: KVNamespace): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  const json = (status: number, error: string) => Response.json({ error }, { status, headers });
  if (!kv) return json(503, "Relay registration storage is not configured");
  let url: string | undefined;
  try {
    const payload = await request.json<{ url?: unknown }>();
    url = validRelayOrigin(payload?.url);
  } catch {
    return json(400, "Invalid JSON");
  }
  if (!url) return json(400, "Provide an HTTPS relay origin");
  try {
    await kv.put(relayKey, url);
  } catch {
    return json(503, "Could not save relay registration");
  }
  return new Response(null, { status: 204, headers });
}
