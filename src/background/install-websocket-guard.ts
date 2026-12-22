// Side-effect import: must be the first import of the service worker entry so
// the guard is in place before any client opens a socket.
import { installWebSocketSendGuard } from "./websocket-guard";

installWebSocketSendGuard();
