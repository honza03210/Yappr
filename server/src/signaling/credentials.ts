import type {Socket} from "socket.io";
import {IceServers} from "../ice-server-array.js";

/**
 * ICE (STUN/TURN) server provisioning.
 *
 * Providers, in order of preference - configured through environment variables (see server/.env.example):
 *  1. Cloudflare Realtime TURN - free up to 1000 GB/month, short-lived credentials generated server-side.
 *     CLOUDFLARE_TURN_KEY_ID, CLOUDFLARE_TURN_KEY_API_TOKEN
 *  2. Metered Open Relay - free up to 20 GB/month.
 *     METERED_DOMAIN (e.g. yourapp.metered.live), METERED_API_KEY
 *  3. The static list in ice-server-array.ts (STUN only by default - works on LAN / simple NATs only).
 *
 * The secrets never reach the browser - clients only receive the generated ICE server list.
 * One credential set is cached and shared, so the provider API is called rarely.
 */

type IceServer = { urls: string | string[], username?: string, credential?: string };

// credentials are valid for 48h (Cloudflare's maximum) and refreshed once less than 24h remain,
// so every client gets credentials valid for at least 24h - longer than any realistic session
const CLOUDFLARE_TTL_SECONDS = 48 * 3600;
const REFRESH_WHEN_REMAINING_MS = 24 * 3600 * 1000;
// Metered's credentials don't expire on their own, just refresh the list now and then
const METERED_CACHE_MS = 3600 * 1000;
// after a provider failure, don't hammer it - serve the fallback for a while
const FAILURE_BACKOFF_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 4000;

let cache: { servers: IceServer[], refreshAt: number } | null = null;
let inFlight: Promise<IceServer[]> | null = null;
let lastFailure = 0;

async function fetchCloudflare(keyId: string, token: string): Promise<IceServer[]> {
    const response = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
        method: "POST",
        headers: {"Authorization": `Bearer ${token}`, "Content-Type": "application/json"},
        body: JSON.stringify({ttl: CLOUDFLARE_TTL_SECONDS}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Cloudflare TURN responded ${response.status}`);
    const body = await response.json() as { iceServers?: IceServer[] };
    if (!Array.isArray(body.iceServers) || body.iceServers.length === 0) throw new Error("Cloudflare TURN: no iceServers in response");
    return body.iceServers;
}

async function fetchMetered(domain: string, apiKey: string): Promise<IceServer[]> {
    const response = await fetch(`https://${domain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(apiKey)}`, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Metered TURN responded ${response.status}`);
    const body = await response.json() as IceServer[];
    if (!Array.isArray(body) || body.length === 0) throw new Error("Metered TURN: empty response");
    return body;
}

async function fetchFromProvider(): Promise<{ servers: IceServer[], cacheMs: number } | null> {
    const env = process.env;
    if (env.CLOUDFLARE_TURN_KEY_ID && env.CLOUDFLARE_TURN_KEY_API_TOKEN) {
        const servers = await fetchCloudflare(env.CLOUDFLARE_TURN_KEY_ID, env.CLOUDFLARE_TURN_KEY_API_TOKEN);
        return {servers, cacheMs: CLOUDFLARE_TTL_SECONDS * 1000 - REFRESH_WHEN_REMAINING_MS};
    }
    if (env.METERED_DOMAIN && env.METERED_API_KEY) {
        return {servers: await fetchMetered(env.METERED_DOMAIN, env.METERED_API_KEY), cacheMs: METERED_CACHE_MS};
    }
    return null;
}

/**
 * Returns the ICE servers to hand out. Never throws - falls back to the static list.
 */
export async function getIceServers(): Promise<IceServer[]> {
    const now = Date.now();
    if (cache && now < cache.refreshAt) return cache.servers;
    if (now - lastFailure < FAILURE_BACKOFF_MS) return cache?.servers ?? IceServers;

    inFlight ??= (async () => {
        try {
            const result = await fetchFromProvider();
            if (!result) return IceServers;
            cache = {servers: result.servers, refreshAt: Date.now() + result.cacheMs};
            return result.servers;
        } catch (err) {
            lastFailure = Date.now();
            console.error("Fetching TURN credentials failed, using fallback ICE servers:", err);
            // an expired-soon cache entry is still better than STUN only
            return cache?.servers ?? IceServers;
        } finally {
            inFlight = null;
        }
    })();
    return inFlight;
}

/** Clears the cached credentials - for tests */
export function resetIceServerCache(): void {
    cache = null;
    inFlight = null;
    lastFailure = 0;
}

export function describeIceProvider(): string {
    const env = process.env;
    if (env.CLOUDFLARE_TURN_KEY_ID && env.CLOUDFLARE_TURN_KEY_API_TOKEN) return "Cloudflare TURN";
    if (env.METERED_DOMAIN && env.METERED_API_KEY) return "Metered TURN";
    return "static ice-server-array.ts (no TURN configured - connections across strict NATs will fail)";
}

export async function sendUserCredentials(socket: Socket, _user: string): Promise<void> {
    socket.emit("userCredentials", {selfID: socket.id, credentials: await getIceServers()});
}
