// Preloaded into next by server.mjs (`node --import`). Stamps every request with
// the socket's remote address before next sees it, overwriting any client copy,
// so the proxy can tell a real loopback caller from a peer that only spells a
// loopback Host. See origin-guard.mjs.

import { subscribe } from "node:diagnostics_channel";
import { PEER_HEADER, PEER_STAMPED_ENV } from "./origin-guard.mjs";

subscribe("http.server.request.start", ({ request }) => {
  request.headers[PEER_HEADER] = request.socket?.remoteAddress ?? "";
});
process.env[PEER_STAMPED_ENV] = "1";
