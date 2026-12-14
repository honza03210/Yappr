/**
 * The Socket.IO protocol between the browser client and the signaling server.
 * Types only (a declaration file): both sides import it with `import type`, so nothing ships at runtime.
 * The server still validates everything it receives - these types describe well-behaved clients.
 */

export interface SessionDescription {
    type: "offer" | "answer";
    sdp: string;
}

export interface IceCandidate {
    candidate: string;
    sdpMid: string | null;
    sdpMLineIndex: number | null;
    usernameFragment?: string | null;
}

export interface IceServer {
    urls: string | string[];
    username?: string;
    credential?: string;
}

export interface JoinRequest {
    roomId: string;
    name: string;
    /** empty for an open room */
    password: string;
    /** http(s) URL of a profile picture, or empty */
    pfpUrl: string;
    /** echoed in the reply, so the client knows which join a reply answers */
    joinId?: number;
}

export interface RoomSummary {
    /** the room's name as its first member typed it */
    roomID: string;
    numberOfUsers: number;
}

/** Events the client sends */
export interface ClientToServerEvents {
    listRooms: () => void;
    join: (request: JoinRequest) => void;
    /** leaves the room, or cancels a join the server is still processing */
    roomLeave: () => void;
    offer: (payload: { dest: string, sdp: SessionDescription }) => void;
    answer: (payload: { dest: string, sdp: SessionDescription }) => void;
    candidate: (payload: { dest: string, candidate: IceCandidate }) => void;
}

/** Events the server sends */
export interface ServerToClientEvents {
    /** sent on every (re)connection */
    connected: () => void;
    /** the open rooms: once on connecting, on request, and whenever they change while not in a room */
    listRooms: (payload: { roomsList: RoomSummary[] }) => void;
    roomConnected: (payload: { selfID: string, roomID: string, memberCount: number, joinId?: number }) => void;
    /** a join was refused (or cancelled with roomLeave) */
    joinRefused: (payload: { message: string, joinId?: number }) => void;
    userCredentials: (payload: { selfID: string, credentials: IceServer[] }) => void;
    PeerJoined: (payload: { id: string, username: string, pfpUrl: string }) => void;
    userDisconnected: (payload: { id: string }) => void;
    getOffer: (payload: { id: string, sdp: SessionDescription, username: string, pfpUrl: string }) => void;
    getAnswer: (payload: { id: string, sdp: SessionDescription }) => void;
    getCandidate: (payload: { id: string, candidate: { candidate: IceCandidate } }) => void;
}
