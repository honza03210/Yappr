import {Socket} from "socket.io-client";
import {PeerConnection} from "../audio/peer-connection";
import {ClientPositions, Position} from "../position/client-positions";
import {StatSample} from "../audio/stat-sample";
import {bindSignalingEvents} from "./events";
import type {ClientToServerEvents, JoinRequest, ServerToClientEvents} from "../../../shared/protocol";


export type SignalingSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/** ICE candidates received before the peer connection was ready for them */
export type CandidateQueue = { [peerId: string]: { popped: boolean, queue: { candidate: RTCIceCandidateInit }[] } };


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
    /** the room this client wants to be in, sent again after a signaling reconnect; null when it wants none */
    joinPayload: JoinRequest | null = null;
    private lastJoinId = 0;
    /** the join whose reply the client is waiting for */
    private pendingJoinId: number | null = null;
    /** joins the server hasn't answered yet, cancelled ones included */
    private unanswered = new Map<number, () => void>();
    readonly credentialsReady: Promise<void>;
    private resolveCredentials!: () => void;

    /**
     * @param socket connection to the signaling server
     * @param clientPositions the local player's position source (the game)
     */
    constructor(socket: SignalingSocket, readonly clientPositions: ClientPositions) {
        this.socket = socket;
        this.credentialsReady = new Promise(r => this.resolveCredentials = r);
        socket.on("disconnect", () => this.forgetJoins());
        bindSignalingEvents(this);
    }

    /**
     * Sends an event to the signaling server
     */
    Send<E extends keyof ClientToServerEvents>(event: E, ...args: Parameters<ClientToServerEvents[E]>) {
        this.socket.emit(event, ...args);
    }

    /** Asks to join a room. The reply is matched to this request by its join id. */
    join(request: JoinRequest) {
        this.joinPayload = request;
        this.sendJoin();
    }

    /** Joins the wanted room again (after a reconnect: the server forgot this client) */
    rejoin() {
        if (this.joinPayload) this.sendJoin();
    }

    private sendJoin() {
        const joinId = ++this.lastJoinId;
        this.pendingJoinId = joinId;
        this.unanswered.set(joinId, () => {});
        this.Send("join", {...this.joinPayload!, joinId});
    }

    /**
     * Records the server's reply to a join
     * @returns whether it answers the join the client is waiting for (otherwise it is stale: cancelled or superseded)
     */
    takeJoinReply(joinId: number | undefined): boolean {
        if (joinId === undefined) return false;
        this.unanswered.get(joinId)?.();
        this.unanswered.delete(joinId);
        if (joinId !== this.pendingJoinId) return false;
        this.pendingJoinId = null;
        return true;
    }

    /**
     * Resolves once the server answered every join sent so far (a new join while one is still being
     * processed would be refused), or after a few seconds
     */
    whenJoinsAnswered(): Promise<void> {
        if (this.unanswered.size === 0) return Promise.resolve();
        return new Promise(resolve => {
            const timer = setTimeout(done, 5000);
            const waiting = new Set(this.unanswered.keys());
            function done() {
                clearTimeout(timer);
                resolve();
            }
            for (const id of waiting) {
                const previous = this.unanswered.get(id)!;
                this.unanswered.set(id, () => {
                    previous();
                    waiting.delete(id);
                    if (waiting.size === 0) done();
                });
            }
        });
    }

    /** Stops a join the server is still processing; its reply will be ignored */
    cancelJoin() {
        if (this.pendingJoinId !== null) this.Send("roomLeave");
        this.pendingJoinId = null;
        this.joinPayload = null;
    }

    /** Leaves the room */
    leave() {
        this.pendingJoinId = null;
        this.joinPayload = null;
        this.Send("roomLeave");
    }

    /** The connection to the server dropped: it forgot every join, none will be answered */
    forgetJoins() {
        this.pendingJoinId = null;
        for (const answered of this.unanswered.values()) answered();
        this.unanswered.clear();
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
