# Hand Cricket

Two-player online hand cricket. Create or join a private room with a 6-character code, ready up, optionally connect cameras (WebRTC), and play a server-authoritative match.

## Architecture

```
client/   React 19 + Vite frontend (deploy to Vercel)
worker/   Cloudflare Worker + RoomCoordinator Durable Object (native WebSocket)
server/   Legacy Socket.IO prototype. Not used any more. Safe to delete.
```

- The Worker exposes `GET /health` and a WebSocket at `/ws` (`?action=create` or `?action=join&room=CODE`).
- One `RoomCoordinator` Durable Object per room holds players, ready state, match state and relays WebRTC signaling.
- The server plays every ball using the same engine as the client (`client/src/services/game/handCricketEngine.js`, unchanged). The worker imports that file by relative path, so deploy the worker from a full checkout of this repo.
- Rules: numbers 0 to 6, same number is out, otherwise the batter scores their number, one wicket ends an innings, target is first-innings runs + 1, ties supported.
- Each player picks their own number; both are revealed together. The host starts the match. Batting order alternates on rematch.
- Players get a stable `playerId` + token, so a refresh or dropped connection rejoins the same seat. Third players are rejected. Stale rooms are cleaned up.
- Camera is optional. Hand detection (MediaPipe Hand Landmarker) can suggest a number: 0 to 5 fingers, thumbs up = 6. The 0-6 buttons always work.

## Local development

```bash
# terminal 1: worker
cd worker
npm install
npm run dev            # http://localhost:8787

# terminal 2: client
cd client
npm install
cp .env.example .env   # set VITE_WS_URL=ws://localhost:8787
npm run dev            # http://localhost:5173
```

Tests:

```bash
cd worker && npm test        # room/game logic unit tests
cd worker && npm run test:e2e   # starts nothing itself: run `npm run dev` first, then this
cd client && npm test        # engine + hand classifier tests
cd client && npm run lint && npm run build
```

## Deploy

### 1. Worker (Cloudflare)

```bash
cd worker
npm install
npx wrangler login
npx wrangler deploy
```

Set the allowed browser origins in `worker/wrangler.toml` (`ALLOWED_ORIGINS`, comma separated, `https://*.vercel.app` style wildcards work). Redeploy after changing it.

**Existing deployment and migrations.** `wrangler.toml` declares `RoomCoordinator` with migration tag `v1` (`new_sqlite_classes`). If your live worker already has a `RoomCoordinator` migration, `wrangler deploy` may complain about migrations or class mismatch. In that case compare `wrangler.toml` with the deployed state (Cloudflare dashboard, Workers, Durable Objects) and adjust the tag or class type to match before deploying. Do not delete the class on a live worker unless you want to lose its rooms.

### 2. Frontend (Vercel)

- Root directory: `client`
- Build command: `npm run build`, output directory: `dist`
- Environment variable (Production and Preview): `VITE_WS_URL=wss://<your-worker>.workers.dev`
- Redeploy after setting it. Vite reads it at build time.

The URL must be `wss://` in production. The worker rejects origins not listed in `ALLOWED_ORIGINS`.

## Environment variables

| Variable | Where | Purpose |
| --- | --- | --- |
| `VITE_WS_URL` | client (build time) | Worker WebSocket base URL |
| `VITE_HAND_MODEL_URL`, `VITE_MEDIAPIPE_WASM_URL` | client, optional | Override MediaPipe model / WASM locations |
| `ALLOWED_ORIGINS`, `STALE_ROOM_MINUTES`, `LOBBY_GRACE_MINUTES`, `MATCH_GRACE_MINUTES` | worker `[vars]` | Origin allowlist and room cleanup |

Never commit `.env` or `.dev.vars`. Only `*.example` files are tracked.

## Known limits

- WebRTC uses STUN only. Some networks (strict NAT, corporate) need a TURN server to show video.
- Hand detection loads a model and WASM from public CDNs on first use.
