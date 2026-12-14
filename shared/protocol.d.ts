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
    roomLeave: () => void;
    offer: (payload: { dest: string, sdp: SessionDescription }) => void;
    answer: (payload: { dest: string, sdp: SessionDescription }) => void;
    candidate: (payload: { dest: string, candidate: IceCandidate }) => void;
    answerAck: (payload: { dest: string }) => void;
}

/** Events the server sends */
export interface ServerToClientEvents {
    /** sent on every (re)connection */
    connected: () => void;
    listRooms: (payload: { roomsList: RoomSummary[] }) => void;
    roomConnected: (payload: { selfID: string, roomID: string, memberCount: number }) => void;
    /** a join or another request was refused */
    error: (payload: { message: string }) => void;
    userCredentials: (payload: { selfID: string, credentials: IceServer[] }) => void;
    PeerJoined: (payload: { id: string, username: string, pfpUrl: string }) => void;
    userDisconnected: (payload: { id: string }) => void;
    listUsers: (payload: { selfID: string, userIDs: string[] }) => void;
    getOffer: (payload: { id: string, sdp: SessionDescription, username: string, pfpUrl: string }) => void;
    getAnswer: (payload: { id: string, sdp: SessionDescription }) => void;
    getAnswerAck: (payload: { id: string }) => void;
    getCandidate: (payload: { id: string, candidate: { candidate: IceCandidate } }) => void;
}
