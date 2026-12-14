// Fallback ICE servers, used when no TURN provider is configured in server/.env
// (see server/.env.example) or when fetching TURN credentials fails.
// STUN alone is enough on LAN and for most home NATs, but not for strict firewalls / symmetric NATs.
export const IceServers = [
    {
        urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"],
    }
];
