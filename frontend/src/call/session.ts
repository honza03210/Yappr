import type {Socket} from "socket.io-client";
import {Emitter} from "./emitter";
import {LocalAudio} from "./local-audio";
import {Peer} from "./peer";
import type {ClientPositions} from "../position/client-positions";
import type {StatSample} from "./stat-sample";
import type {
    ClientToServerEvents,
    IceServer,
    JoinRequest,
    RoomSummary,
    ServerToClientEvents,
} from "../../../shared/protocol";

export type SignalingSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export type SessionEvents = {
    /** the open rooms changed */
    rooms: (rooms: RoomSummary[]) => void;
    /** the server let us into the room (first join or a rejoin after reconnecting) */
    joined: (info: { roomName: string, memberCount: number, name: string }) => void;
    /** the server refused the join */
    joinRefused: (message: string) => void;
    /** lost the signaling server while in (or joining) a room; it reconnects by itself */
    connectionLost: () => void;
    /** the signaling server is back and the room is being joined again */
    rejoining: () => void;
    /** the signaling server can't be reached at all */
    serverUnreachable: () => void;
    serverReachable: () => void;
    /** someone is connecting: their row should appear right away */
    peerAdded: (peer: Peer) => void;
    peerRemoved: (peer: Peer, announce: boolean) => void;
};

/**
 * The client's side of a call, without any page: the signaling connection, which room it wants to be
 * in, the people in it and the local audio. The page listens to its events and calls its methods.
 */
export class Session extends Emitter<SessionEvents> {
    readonly audio = new LocalAudio();
    readonly peers = new Map<string, Peer>();
    iceServers: IceServer[] = [];
    /** the room this client wants to be in, sent again after a reconnect; null when it wants none */
    joinRequest: JoinRequest | null = null;
    private readonly credentialsReady: Promise<void>;
    private resolveCredentials!: () => void;
    private lastJoinId = 0;
    /** the join whose reply the client is waiting for */
    private pendingJoinId: number | null = null;
    /** joins the server hasn't answered yet, cancelled ones included */
    private readonly unanswered = new Map<number, () => void>();

    /**
     * @param socket connection to the signaling server
     * @param positions the local player's position source (the game)
     * @param collectStats record connection statistics of every peer, once a second
     */
    constructor(private readonly socket: SignalingSocket, readonly positions: ClientPositions, readonly collectStats = false) {
        super();
        this.credentialsReady = new Promise(resolve => this.resolveCredentials = resolve);
        this.bindServerEvents();
    }

    send<E extends keyof ClientToServerEvents>(event: E, ...args: Parameters<ClientToServerEvents[E]>) {
        this.socket.emit(event, ...args);
    }

    /** Asks for the open rooms (they also arrive by themselves whenever they change) */
    requestRooms() {
        this.send("listRooms");
    }

    /** Asks to join a room. The reply is matched to this request by its join id. */
    join(request: JoinRequest) {
        this.joinRequest = request;
        this.sendJoin();
    }

    /** Stops a join the server is still processing; its reply will be ignored */
    cancelJoin() {
        if (this.pendingJoinId !== null) this.send("roomLeave");
        this.pendingJoinId = null;
        this.joinRequest = null;
    }

    /** Leaves the room: every connection closes and the microphone is released */
    leave() {
        this.pendingJoinId = null;
        this.joinRequest = null;
        this.send("roomLeave");
        this.dropAllPeers(false);
        this.audio.stop();
    }

    /**
     * Resolves once the server answered every join sent so far (a new join while one is still being
     * processed would be refused), or after a few seconds
     */
    whenJoinsAnswered(): Promise<void> {
        if (this.unanswered.size === 0) return Promise.resolve();
        return new Promise(resolve => {
            const waiting = new Set(this.unanswered.keys());
            const timer = setTimeout(done, 5000);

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

    setMuted(muted: boolean) {
        this.audio.setMuted(muted);
    }

    /**
     * Switches echo cancellation / noise suppression in the middle of a call: gets a new microphone
     * track and swaps it into every connection
     * @throws the getUserMedia error when the new track can't be had
     */
    async setVoiceProcessing(on: boolean) {
        const {track, old} = await this.audio.switchProcessing(on);
        for (const peer of this.peers.values()) await peer.replaceTrack(track);
        old?.getTracks().forEach(t => t.stop());
    }

    /** Connection statistics of everyone in the room, by peer id */
    stats(): Record<string, StatSample[]> {
        return Object.fromEntries([...this.peers].map(([id, peer]) => [id, peer.stats]));
    }

    private sendJoin() {
        const joinId = ++this.lastJoinId;
        this.pendingJoinId = joinId;
        this.unanswered.set(joinId, () => {});
        this.send("join", {...this.joinRequest!, joinId});
    }

    /**
     * Records the server's reply to a join
     * @returns whether it answers the join the client is waiting for (otherwise it is stale: cancelled or superseded)
     */
    private takeJoinReply(joinId: number | undefined): boolean {
        if (joinId === undefined) return false;
        this.unanswered.get(joinId)?.();
        this.unanswered.delete(joinId);
        if (joinId !== this.pendingJoinId) return false;
        this.pendingJoinId = null;
        return true;
    }

    private addPeer(id: string, username: string, pfpUrl: string, initiator: boolean): Peer | undefined {
        if (this.peers.has(id)) {
            console.error("already connected to", id);
            return undefined;
        }
        const peer = new Peer(this, id, username, pfpUrl, initiator);
        this.peers.set(id, peer);
        this.positions.SendServerEvent(`PLAYER_JOIN;${username};${id}`);
        this.emit("peerAdded", peer);
        return peer;
    }

    private removePeer(id: string, announce: boolean) {
        const peer = this.peers.get(id);
        if (!peer) return;
        this.peers.delete(id);
        peer.close();
        this.positions.SendServerEvent(`PLAYER_LEFT;${id}`);
        this.emit("peerRemoved", peer, announce);
    }

    private dropAllPeers(announce: boolean) {
        for (const id of [...this.peers.keys()]) this.removePeer(id, announce);
    }

    private bindServerEvents() {
        const socket = this.socket;
        // a failing handler is logged and never breaks the others
        const on = <E extends keyof ServerToClientEvents>(event: E, handler: (...args: Parameters<ServerToClientEvents[E]>) => void | Promise<void>) => {
            socket.on(event, (async (...args: Parameters<ServerToClientEvents[E]>) => {
                try {
                    await handler(...args);
                } catch (e) {
                    console.error(`handling signaling event ${event} failed:`, e);
                }
            }) as never);
        };

        socket.on("connect", () => this.emit("serverReachable"));
        socket.on("connect_error", () => this.emit("serverUnreachable"));
        socket.on("disconnect", () => {
            // the server forgot every join: none will be answered
            this.pendingJoinId = null;
            for (const answered of this.unanswered.values()) answered();
            this.unanswered.clear();
            if (this.joinRequest) this.emit("connectionLost");
        });

        on("connected", () => {
            console.log("Successfully connected to the signaling server");
            // reconnected after losing the server: it gave us a new id and forgot us, so drop the
            // old connections and rejoin - the others reconnect to the new id
            if (!this.joinRequest) return;
            console.log("Rejoining the room after reconnecting to the signaling server");
            this.dropAllPeers(false);
            this.emit("rejoining");
            this.sendJoin();
        });

        on("listRooms", data => this.emit("rooms", Array.isArray(data?.roomsList) ? data.roomsList : []));

        on("roomConnected", data => {
            // in a room this client no longer wants (the join was cancelled): leave it again
            if (!this.takeJoinReply(data.joinId)) {
                this.send("roomLeave");
                return;
            }
            this.emit("joined", {roomName: data.roomID, memberCount: data.memberCount || 1, name: this.joinRequest?.name ?? ""});
        });

        on("joinRefused", data => {
            // the answer to a cancelled or superseded join
            if (!this.takeJoinReply(data.joinId)) return;
            console.warn("Join refused: " + data.message);
            // a refused (re)join must not be retried automatically
            this.joinRequest = null;
            this.dropAllPeers(false);
            this.emit("joinRefused", data.message ?? "Something went wrong");
        });

        on("userCredentials", data => {
            this.iceServers = data.credentials;
            this.resolveCredentials();
        });

        on("PeerJoined", async data => {
            await this.credentialsReady;
            await this.addPeer(data.id, data.username, data.pfpUrl, true)?.offer();
        });

        on("getOffer", async data => {
            await this.credentialsReady;
            // an existing connection is being renegotiated (ICE restart)
            const peer = this.peers.get(data.id) ?? this.addPeer(data.id, data.username, data.pfpUrl, false);
            await peer?.answer(data.sdp);
        });

        on("getAnswer", async data => {
            const peer = this.peers.get(data.id);
            if (!peer) {
                console.warn("getAnswer: no peer connection for", data.id);
                return;
            }
            await peer.acceptAnswer(data.sdp);
        });

        on("getCandidate", async data => {
            const peer = this.peers.get(data.id);
            if (!peer) {
                console.error("getCandidate: no peer connection for", data.id);
                return;
            }
            await peer.addCandidate(data.candidate.candidate);
        });

        on("userDisconnected", data => this.removePeer(data.id, true));
    }
}
