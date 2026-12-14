/**
 * Address of the signaling server.
 * By default the page talks to the server it was loaded from (the signaling server also serves this
 * frontend, and the Vite dev server proxies /socket.io to it). Set VITE_SIGNALING_URL at build time
 * (see frontend/.env.example) only when the frontend is hosted somewhere else than the server.
 */
export const ServerConfig = {
    url: import.meta.env.VITE_SIGNALING_URL || globalThis.location.origin,
}
