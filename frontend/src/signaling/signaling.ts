import {Socket} from "socket.io-client";
import {PeerConnection} from "../audio/peer-connection";
import {ClientPositions, Position} from "../position/client-positions";
import {StatSample} from "../audio/stat-sample";
import {bindSignalingEvents} from "./events";
import type {ClientToServerEvents, JoinRequest, ServerToClientEvents} from "../../../shared/protocol";

export type SignalingSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/** ICE candidates received before the peer connection was ready for them */
export type CandidateQueue = { [peerId: string]: { popped: boolean, queue: { candidate: RTCIceCandidateInit }[] } };

export type JoinPayload = JoinRequest;

/**
 * The client's session: connection to the signaling server plus all state about the room and its peers
 */
export class Signaling {
    IceServers: RTCIceServer[] = [];
    readonly socket: SignalingSocket;
    IceCandidateQueue: CandidateQueue = {};
    readonly peerConnections: { [peerId: string]: PeerConnection } = {};
    readonly peerPositions: { [peerId: string]: Position } = {};
    readonly peerStats: { [peerId: string]: StatSample[] } = {};
    /** per-peer teardown functions (timers, audio nodes, ...) run when the peer leaves */
    private peerCleanups: { [peerId: string]: (() => void)[] } = {};
    /** the last join request, kept to rejoin the room after a signaling reconnect; null when not in a room */
    joinPayload: JoinPayload | null = null;
    readonly credentialsReady: Promise<void>;
    private resolveCredentials!: () => void;

    /**
     * @param socket connection to the signaling server
     * @param clientPositions the local player's position source (the game)
     */
    constructor(socket: SignalingSocket, readonly clientPositions: ClientPositions) {
        this.socket = socket;
        this.credentialsReady = new Promise(r => this.resolveCredentials = r);
        bindSignalingEvents(this);
    }

    /**
     * Sends an event to the signaling server
     */
    Send<E extends keyof ClientToServerEvents>(event: E, ...args: Parameters<ClientToServerEvents[E]>) {
        this.socket.emit(event, ...args);
    }

    /**
     * Registers a function to run when the peer with the given id leaves
     */
    addPeerCleanup(id: string, cleanup: () => void) {
        (this.peerCleanups[id] ??= []).push(cleanup);
    }

    /**
     * Runs and forgets all cleanup functions registered for the peer
     */
    runPeerCleanups(id: string) {
        for (const cleanup of this.peerCleanups[id] ?? []) {
            try {
                cleanup();
            } catch (e) {
                console.error("peer cleanup failed:", e);
            }
        }
        delete this.peerCleanups[id];
    }

    /**
     * Closes the connection to the signaling server
     */
    Close() {
        this.socket.close();
    }

    /**
     * Resolves the credentialsReady promise. Called by the userCredentials
     * event handler once ICE servers have arrived from the signaling server
     */
    notifyCredentialsReady() {
        this.resolveCredentials();
    }
}
