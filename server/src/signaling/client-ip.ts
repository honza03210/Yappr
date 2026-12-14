import type {Socket} from "socket.io";

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * Best-effort client IP for rate limiting.
 * X-Forwarded-For is only trusted when the connection comes from localhost, i.e. from a local
 * reverse proxy / tunnel (ngrok, cloudflared, nginx). Otherwise anyone could spoof it.
 */
export function clientIp(socket: Socket): string {
    const address = socket.handshake.address;
    if (LOOPBACK.has(address)) {
        const forwarded = socket.handshake.headers["x-forwarded-for"];
        const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
        if (first) return first;
    }
    return address;
}
