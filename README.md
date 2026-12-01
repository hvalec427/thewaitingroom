# Presence

A free, no-login embeddable script. Anyone can add
`https://presence.hvalec.com/widget.js` to their site and get a live visitor
count, live peer cursors, and floating typed chat bubbles, scoped to a room
name of their choosing.

## Routes

| Route             | Description                                                   |
|--------------------|-----------------------------------------------------------------|
| `GET /`            | Product landing page                                           |
| `GET /widget.js`   | The embeddable presence script (static file)                   |
| `GET /:room`       | Self-serve setup page for a room: embed snippet + live demo    |
| `GET /waiting-room` | Standalone waiting-room/countdown page (internal `__waiting-room__` room, badge hidden) |
| `GET /health`      | Health check, returns `{ ok: true }`                            |
| `WS /ws?room=<id>` | Presence + live cursor/typing broadcast channel, namespaced per room |

## How the presence widget works

Anyone visits `https://presence.hvalec.com/<room-name>` and gets a copy-paste
snippet:

```html
<script src="https://presence.hvalec.com/widget.js" data-room="room-name" async></script>
```

Dropped into any site, it:

- opens a WebSocket to `/ws?room=room-name` on this server,
- shows a small fixed badge with the live visitor count,
- renders other visitors' cursors and typed messages as a pointer-events-none
  overlay across the page,
- captures typing globally *except* when focus is inside the host page's own
  inputs, textareas, selects, or contenteditable elements, so it never
  interferes with the embedding site's own forms.

Rooms are just strings — there is no signup or ownership, so two sites using
the same room name will share presence (by design, matching the "no login"
goal). Rooms are unlisted, not private: there's no access control beyond not
telling someone the room name. There is no server-side rendering per room
beyond the setup page; state lives in memory per room and resets on server
restart.

Since nothing is reserved or verified, the convention is to use your own
domain as the room name — it's already unique to you, so it's an easy way to
avoid colliding with someone else's room.

### Widget options

The `<script>` tag also accepts:

| Attribute              | What it does                                                              |
|--------------------------|------------------------------------------------------------------------|
| `data-badge="false"`     | Hides the visitor-count badge                                          |
| `data-cursors="false"`   | Fully disables cursors — nothing rendered or sent                      |
| `data-messages="false"`  | Fully disables typing bubbles — nothing captured, rendered, or sent    |
| `data-uid="…"`           | Overrides the auto-generated, `sessionStorage`-persisted visitor identity |
| `data-accent="#rrggbb"`  | Foreground colour (cursors, message text, badge text/LED, borders). Default `#eecf6d`. 6-digit hex |
| `data-surface="#rrggbb"` | Background of message bubbles and badge. Default `#45050c`. 6-digit hex |
| `data-mobile="true"`     | On touchscreens, cursors and messages are off by default (badge still works). This turns them on: cursors follow touch drags, typing uses a tap-to-type bar |

It also dispatches a `presence:update` event on `window` (`detail: { room,
count, you }`) so a page can build its own UI instead of the built-in badge.

Colours can also be changed at runtime; the live widget is restyled in place:

```js
window.PresenceWidget.setColors('#ffffff', '#111827'); // accent, surface
```

Either argument can be falsy to keep the current value. `window.PresenceWidget`
exists once the script has run, so with `async` call it after load.

## Limits

- **WebSocket connections:** at most 5 concurrent per IP. Extra sockets are
  closed with code `1008` "Too many connections from this IP". Several tabs or
  visitors behind one NAT/office IP share this cap, so a 6th tab won't connect.
- **WebSocket messages:** 40 per second per socket; messages over the limit are
  silently dropped.
- **Payload size:** inbound frames are capped at 4 KiB (larger frames close the
  socket). Typed text is truncated to 280 characters and room ids to 128.
- **HTTP, per IP:** 300 requests per 5 minutes across dynamic routes, plus 20
  per minute on `GET /:room` setup pages. Over-limit requests get a `429` JSON
  response with a `Retry-After` header. Static files in `public/` (including
  `widget.js`) are served before the limiter and aren't counted.
- **Memory:** rooms with nobody connected are dropped after about 5 minutes.
  All state is in memory and resets on restart.

## File layout

- `server.js` — Express app: serves `public/`, and runs a `ws` WebSocket
  server (mounted at `/ws`) with per-room presence state.
- `public/landing.html` — the product landing page (`/`).
- `public/widget.js` — the embeddable presence script.
- `public/room.html` — server-templated setup page for `/:room`.
- `public/landing.css`, `landing.js`, `room.css`, `room.js` — styles and
  scripts for the landing and setup pages.
- `public/waiting-room.html`, `waiting-room.css`, `waiting-room.js` — the
  standalone countdown page (`/waiting-room`); the JS fetches
  `/celebration-date` and `/celebration` for its timer.

## Running locally

Requires Node.js (>= 20.4) and Yarn.

```bash
yarn install
yarn dev      # or: yarn start
yarn test     # node --test (no extra dependencies)
```

Then open `http://localhost:3001`.

## Deploying

Deploy as any Node.js web service (e.g. Coolify, Render, Fly.io, a plain VPS):

- Build/start command: `yarn install && yarn start`
- The server listens on `process.env.PORT` (defaults to `3001`) — set `PORT` if
  your platform requires a specific one.
- `TRUST_PROXY_HOPS`: the number of reverse proxies in front of the app
  (default `1`, which fits Coolify/Traefik). Set it to `2` if a CDN such as
  Cloudflare sits in front of Coolify, or `0` when the server is exposed
  directly with no proxy. It decides which `X-Forwarded-For` entry is the real
  client IP (used for rate limits and the per-IP WebSocket cap) and whether
  `X-Forwarded-Proto` is honoured. Too high lets clients spoof their IP; too
  low makes everyone share the proxy's IP for rate limits.
- No other environment variables or external services are required.
- `trust proxy` is enabled (`server.js:16`). Client IPs for all per-IP limits
  come from the **first** `X-Forwarded-For` entry. Run behind a reverse proxy
  that sets or overwrites `X-Forwarded-For` with the real client IP. If the
  header is missing, every client looks like the proxy's IP and they all share
  one 5-connection cap. If the proxy passes a client-supplied header through,
  the limits can be spoofed.
