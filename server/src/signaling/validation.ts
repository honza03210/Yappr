/**
 * Validation of untrusted payloads received from clients.
 * Every handler must go through these before touching state - a malformed payload
 * must never be able to throw inside the server.
 */

export const LIMITS = {
    roomIdLength: 64,
    usernameLength: 32,
    passwordLength: 128,
    pfpUrlLength: 512,
    socketIdLength: 64,
    sdpLength: 20_000,
    candidateLength: 1_000,
} as const;

export function isBoundedString(value: unknown, maxLength: number, minLength = 0): value is string {
    return typeof value === "string" && value.length >= minLength && value.length <= maxLength;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type JoinPayload = { roomId: string, name: string, password: string, pfpUrl: string };

export function parseJoin(data: unknown): JoinPayload | null {
    if (!isObject(data)) return null;
    const {roomId, name, password, pfpUrl} = data;
    if (!isBoundedString(roomId, LIMITS.roomIdLength, 1)) return null;
    if (!isBoundedString(name, LIMITS.usernameLength, 1)) return null;
    // an empty password is allowed (open room)
    if (!isBoundedString(password ?? "", LIMITS.passwordLength)) return null;
    // the profile picture is optional and dropped when invalid rather than rejecting the join
    const pfp = isBoundedString(pfpUrl, LIMITS.pfpUrlLength) && /^https?:\/\//i.test(pfpUrl) ? pfpUrl : "";
    return {roomId, name, password: (password as string | undefined) ?? "", pfpUrl: pfp};
}

export type SessionDescription = { type: "offer" | "answer", sdp: string };

export function parseSessionDescription(value: unknown, expectedType: "offer" | "answer"): SessionDescription | null {
    if (!isObject(value)) return null;
    if (value.type !== expectedType) return null;
    if (!isBoundedString(value.sdp, LIMITS.sdpLength, 1)) return null;
    return {type: expectedType, sdp: value.sdp};
}

export type IceCandidate = { candidate: string, sdpMid: string | null, sdpMLineIndex: number | null, usernameFragment?: string | null };

export function parseCandidate(value: unknown): IceCandidate | null {
    if (!isObject(value)) return null;
    const {candidate, sdpMid, sdpMLineIndex, usernameFragment} = value;
    if (!isBoundedString(candidate, LIMITS.candidateLength)) return null;
    if (sdpMid != null && !isBoundedString(sdpMid, 64)) return null;
    if (sdpMLineIndex != null && !(Number.isInteger(sdpMLineIndex) && (sdpMLineIndex as number) >= 0 && (sdpMLineIndex as number) < 64)) return null;
    if (usernameFragment != null && !isBoundedString(usernameFragment, 256)) return null;
    return {
        candidate,
        sdpMid: (sdpMid as string | null | undefined) ?? null,
        sdpMLineIndex: (sdpMLineIndex as number | null | undefined) ?? null,
        usernameFragment: (usernameFragment as string | null | undefined) ?? null,
    };
}

export function parseDest(data: unknown): string | null {
    if (!isObject(data)) return null;
    return isBoundedString(data.dest, LIMITS.socketIdLength, 1) ? data.dest : null;
}

export function isObjectPayload(data: unknown): data is Record<string, unknown> {
    return isObject(data);
}
