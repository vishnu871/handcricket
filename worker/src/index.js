import { generateRoomCode, normalizeRoomCode } from "./roomLogic.js";

export { RoomCoordinator } from "./RoomCoordinator.js";

const SERVICE = "hand-cricket-multiplayer";
const MAX_CODE_ATTEMPTS = 8;

// ALLOWED_ORIGINS is a comma separated list. "*" allows everything (development only).
// A leading wildcard such as https://*.vercel.app matches any subdomain.
export function parseAllowedOrigins(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function isOriginAllowed(origin, allowed) {
  if (allowed.includes("*")) return true;
  if (!origin) return false;
  return allowed.some((entry) => {
    if (!entry.includes("*")) return entry === origin;
    const escaped = entry.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[a-z0-9-]+");
    return new RegExp(`^${escaped}$`).test(origin);
  });
}

function corsHeaders(origin, allowed) {
  if (!origin || !isOriginAllowed(origin, allowed)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}

function json(body, status, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const allowed = parseAllowedOrigins(env.ALLOWED_ORIGINS);

    if (url.pathname === "/health") {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders(origin, allowed) });
      }
      return json(
        { success: true, service: SERVICE, transport: "websocket", status: "online" },
        200,
        corsHeaders(origin, allowed),
      );
    }

    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected a WebSocket upgrade.", { status: 426 });
      }

      // Browsers always send Origin on WebSocket handshakes. Non-browser clients may omit it.
      if (origin && !isOriginAllowed(origin, allowed)) {
        return new Response("Origin not allowed.", { status: 403 });
      }
      if (allowed.length === 0 && origin) {
        return new Response("No allowed origins are configured.", { status: 403 });
      }

      const action = url.searchParams.get("action");

      if (action === "create") {
        for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
          const code = generateRoomCode();
          const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
          const forwarded = new URL(request.url);
          forwarded.searchParams.set("room", code);
          const response = await stub.fetch(new Request(forwarded, request));
          if (response.status !== 409) return response;
        }
        return json({ error: "could-not-allocate-room-code" }, 503);
      }

      if (action === "join") {
        const code = normalizeRoomCode(url.searchParams.get("room"));
        if (!code) return json({ error: "invalid-room-code" }, 400);
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const forwarded = new URL(request.url);
        forwarded.searchParams.set("room", code);
        return stub.fetch(new Request(forwarded, request));
      }

      return json({ error: "unknown-action", expected: ["create", "join"] }, 400);
    }

    return json({ success: true, service: SERVICE, endpoints: ["/health", "/ws"] }, 200);
  },
};
