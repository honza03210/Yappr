/**
 * Browser origins allowed to use this signaling server, besides the server's own origin (always allowed).
 * Only needed when the frontend is hosted on a different origin than the server.
 * Extend with ALLOWED_ORIGINS in server/.env (comma separated, e.g. https://example.com,https://foo.ngrok-free.app).
 * Entries must not end with a slash - browsers send origins as scheme://host[:port].
 */
const defaultOrigins = [
    "http://localhost:3000",
    "http://localhost:3001",
    "http://localhost:5173",
    "http://localhost:5174",
    "https://yappr.cz",
    "https://jaguar-magnetic-deer.ngrok-free.app",
];

export const allowedOrigins: string[] = [
    ...defaultOrigins,
    ...(process.env.ALLOWED_ORIGINS ?? "").split(",").map(o => o.trim().replace(/\/+$/, "")).filter(Boolean),
];

/**
 * Whether a request with the given Origin header may connect. Requests without an Origin header
 * (non-browser clients) can't be restricted this way and are allowed; same-origin requests are allowed.
 */
export function isOriginAllowed(origin: string | undefined, host: string | undefined): boolean {
    if (!origin) return true;
    if (allowedOrigins.includes(origin)) return true;
    try {
        return host !== undefined && new URL(origin).host === host;
    } catch {
        return false;
    }
}
