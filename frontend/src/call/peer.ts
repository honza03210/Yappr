import {Emitter} from "./emitter";
import type {Session} from "./session";
import type {StatSample} from "./stat-sample";
import {Position, readPosition} from "../position/position";
import {SetPanNodeParams} from "../configs/panner-config";
import {readLevel, SPEAKING_HOLD_MS, SPEAKING_LEVEL} from "./levels";
import type {IceCandidate, SessionDescription} from "../../../shared/protocol";

export type ConnectionState = "connecting" | "live" | "reconnecting" | "failed";

export type PeerEvents = {
    connection: (state: ConnectionState) => void;
    /** their voice crossed (or fell below) the speaking level */
    speaking: (speaking: boolean) => void;
    /**
     * @param distance distance in game units, or null when either side has no game position
     * @param loudness 0..1, how loud they are at that distance
     */
    proximity: (distance: number | null, loudness: number) => void;
};

const MAX_ICE_RESTARTS = 5;
const ICE_DISCONNECTED_GRACE_MS = 5000;
const ICE_RESTART_CHECK_MS = 10000;
const MAX_PEER_MESSAGE_LENGTH = 4096;
const GAME_EVENT_BURST = 40;
const GAME_EVENTS_PER_SECOND = 20;

/**
 * One other person in the room: the connection to them, the positions data channel, their audio
 * (spatialised by their place in the game), their position and the connection statistics.
 * close() tears all of it down.
 */
export class Peer extends Emitter<PeerEvents> {
    readonly connection: RTCPeerConnection;
    /** where they are in the game, as they report it */
    readonly position = new Position();
    readonly stats: StatSample[] = [];
    /** muted for this user only */
    muted = false;
    /** ICE candidates that arrived before the remote description; null once it is set */
    private pendingCandidates: RTCIceCandidateInit[] | null = [];
    private readonly cleanups: (() => void)[] = [];
    private muteGain: GainNode | undefined;
    private restartAttempts = 0;
    private restartTimer: number | undefined;
    private closed = false;

    /**
     * @param initiator whether this side sends the offer and creates the data channel (it also restarts ICE)
     */
    constructor(private readonly session: Session, readonly id: string, readonly username: string,
                readonly pfpUrl: string, private readonly initiator: boolean) {
        super();
        const pc = new RTCPeerConnection({iceServers: session.iceServers, iceTransportPolicy: "all"});
        this.connection = pc;

        const stream = session.audio.stream;
        stream?.getTracks().forEach(track => pc.addTrack(track, stream));

        if (initiator) {
            this.bindPositions(pc.createDataChannel("positions", {ordered: false, maxRetransmits: 0}));
        } else {
            pc.ondatachannel = event => {
                if (event.channel.label === "positions") this.bindPositions(event.channel);
            };
        }

        pc.onicecandidate = event => {
            if (event.candidate === null) return;
            session.send("candidate", {dest: id, candidate: event.candidate.toJSON() as IceCandidate});
        };
        pc.oniceconnectionstatechange = () => this.onIceState();
        pc.ontrack = event => this.play(event.streams[0]);

        if (session.collectStats) this.collectStats();
    }

    async offer(iceRestart = false) {
        try {
            const sdp = await this.connection.createOffer({offerToReceiveAudio: true, offerToReceiveVideo: false, iceRestart});
            await this.connection.setLocalDescription(sdp);
            this.session.send("offer", {dest: this.id, sdp: sdp as SessionDescription});
        } catch (error) {
            console.error(error);
        }
    }

    /** Answers an offer - the first one and later renegotiations (ICE restarts) */
    async answer(sdp: RTCSessionDescriptionInit) {
        try {
            await this.connection.setRemoteDescription(sdp);
            const answer = await this.connection.createAnswer();
            await this.connection.setLocalDescription(answer);
            this.session.send("answer", {dest: this.id, sdp: answer as SessionDescription});
            await this.flushCandidates();
        } catch (error) {
            console.error(error);
        }
    }

    /** Takes the answer to our offer (the first one or an ICE restart) */
    async acceptAnswer(sdp: RTCSessionDescriptionInit) {
        if (this.connection.signalingState !== "have-local-offer") return;
        await this.connection.setRemoteDescription(sdp);
        await this.flushCandidates();
    }

    async addCandidate(candidate: RTCIceCandidateInit) {
        if (this.pendingCandidates) this.pendingCandidates.push(candidate);
        else await this.connection.addIceCandidate(candidate);
    }

    private async flushCandidates() {
        const queued = this.pendingCandidates ?? [];
        this.pendingCandidates = null;
        for (const candidate of queued) await this.connection.addIceCandidate(candidate);
    }

    /** Swaps the microphone track we send (voice processing switched) */
    async replaceTrack(track: MediaStreamTrack) {
        const sender = this.connection.getSenders().find(s => s.track?.kind === "audio");
        await sender?.replaceTrack(track);
    }

    /** Mutes them for this user only */
    setMuted(muted: boolean) {
        this.muted = muted;
        const gain = this.muteGain;
        if (gain) gain.gain.setValueAtTime(muted ? 0 : 1, gain.context.currentTime);
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        window.clearTimeout(this.restartTimer);
        for (const cleanup of this.cleanups.splice(0)) {
            try {
                cleanup();
            } catch (e) {
                console.error("peer cleanup failed:", e);
            }
        }
        this.connection.close();
    }

    private onIceState() {
        const state = this.connection.iceConnectionState;
        console.log(`ICE connection to ${this.id}: ${state}`);
        switch (state) {
            case "connected":
            case "completed":
                this.restartAttempts = 0;
                window.clearTimeout(this.restartTimer);
                this.restartTimer = undefined;
                this.emit("connection", "live");
                break;
            case "disconnected":
                this.emit("connection", "reconnecting");
                // often recovers by itself (brief network hiccup), give it a moment
                this.scheduleIceRestart(ICE_DISCONNECTED_GRACE_MS);
                break;
            case "failed":
                this.emit("connection", "failed");
                this.scheduleIceRestart(0);
                break;
        }
    }

    /**
     * Recovers a failed or long-disconnected connection with an ICE restart (new candidates, possibly via TURN).
     * Only the side that sent the original offer restarts, so both peers never send offers at once.
     */
    private scheduleIceRestart(delay: number) {
        if (!this.initiator || this.restartTimer !== undefined || this.closed) return;
        this.restartTimer = window.setTimeout(async () => {
            this.restartTimer = undefined;
            const state = this.connection.iceConnectionState;
            if ((state !== "failed" && state !== "disconnected") || this.closed) return;
            if (this.restartAttempts >= MAX_ICE_RESTARTS) {
                console.warn(`giving up on connection to ${this.id} after ${MAX_ICE_RESTARTS} ICE restarts`);
                return;
            }
            this.restartAttempts++;
            console.log(`ICE restart #${this.restartAttempts} for ${this.id}`);
            await this.offer(true);
            // if the restart didn't help, no new state change may come - check again later
            this.scheduleIceRestart(ICE_RESTART_CHECK_MS * this.restartAttempts);
        }, delay);
    }

    /**
     * Their audio: source -> panner (placed by their game position) -> mute gain -> speakers,
     * with a level tap for the speaking indicator
     */
    private play(stream: MediaStream) {
        const audioCtx = this.session.audio.context;
        // Chrome only feeds WebRTC audio into WebAudio while a (muted) media element plays the stream
        const element = new Audio();
        element.muted = true;
        element.srcObject = stream;
        void element.play().catch(() => {});

        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        const panner = audioCtx.createPanner();
        const muteGain = audioCtx.createGain();
        SetPanNodeParams(panner);
        muteGain.gain.value = this.muted ? 0 : 1;
        this.muteGain = muteGain;
        source.connect(panner);
        panner.connect(muteGain);
        muteGain.connect(audioCtx.destination);
        source.connect(analyser);

        analyser.fftSize = 512;
        const buffer = new Uint8Array(analyser.fftSize);
        let lastVoice = -Infinity;
        let speaking = false;
        let frame = 0;
        const draw = (now: number) => {
            if (readLevel(analyser, buffer) > SPEAKING_LEVEL) lastVoice = now;
            const nowSpeaking = now - lastVoice < SPEAKING_HOLD_MS;
            if (nowSpeaking !== speaking) {
                speaking = nowSpeaking;
                this.emit("speaking", speaking);
            }
            frame = requestAnimationFrame(draw);
        };
        frame = requestAnimationFrame(draw);

        // closeness is tracked whether or not the tab is visible (animation frames pause in background tabs)
        const local = this.session.positions;
        const proximity = setInterval(() => {
            placeInSpace(audioCtx, panner, local, this.position);
            if (!local.PositionFormat || !this.position.PositionFormat) {
                this.emit("proximity", null, 1);
                return;
            }
            const distance = Math.hypot(this.position.x - local.x, this.position.y - local.y, this.position.z - local.z);
            this.emit("proximity", distance, loudnessAt(panner, distance));
        }, 250);

        this.cleanups.push(() => {
            clearInterval(proximity);
            cancelAnimationFrame(frame);
            source.disconnect();
            panner.disconnect();
            muteGain.disconnect();
            element.srcObject = null;
        });
    }

    /**
     * The "positions" data channel: sends our position to them, reads theirs, and relays GAME_EVENT
     * messages between the two games
     */
    private bindPositions(dc: RTCDataChannel) {
        const local = this.session.positions;
        // GAME_EVENT messages from the game are forwarded to this channel by ClientPositions
        // (a single listener there survives reconnections of the game websocket)
        local.gameEventChannels.add(dc);

        let interval: number | undefined;
        const stop = () => {
            clearInterval(interval);
            interval = undefined;
            local.gameEventChannels.delete(dc);
        };
        dc.addEventListener("close", stop);
        this.cleanups.push(stop);

        const startSending = () => {
            if (interval !== undefined) return;
            let last = "";
            // only changed positions are sent, at most every 50 ms
            interval = window.setInterval(() => {
                if (dc.readyState !== "open") {
                    if (dc.readyState === "closed") stop();
                    return;
                }
                if (last !== local.RawPositions) {
                    dc.send(local.PositionFormat + ";" + local.RawPositions);
                    last = local.RawPositions;
                }
            }, 50);
        };
        dc.addEventListener("open", startSending);
        if (dc.readyState === "open") startSending();

        // a peer's GAME_EVENTs go straight into the local game - limit how much and how often
        const budget = {tokens: GAME_EVENT_BURST, last: Date.now()};

        dc.onmessage = (event: MessageEvent) => {
            // everything from a peer is untrusted input
            if (typeof event.data !== "string" || event.data.length > MAX_PEER_MESSAGE_LENGTH) return;
            const data = event.data.split(";");
            const format = data[0];

            if (format === "GAME_EVENT") {
                const now = Date.now();
                budget.tokens = Math.min(GAME_EVENT_BURST, budget.tokens + (now - budget.last) / 1000 * GAME_EVENTS_PER_SECOND);
                budget.last = now;
                if (budget.tokens < 1) return;
                budget.tokens--;
                local.Send(event.data);
                return;
            }

            // position message: "FORMAT;x;y;z;pitch;yaw"
            if (!/^[\w-]{1,32}$/.test(format)) return;
            readPosition(this.position, format, data.slice(1));
            if (local.sendPeerPositionsBack) {
                local.SendServerEvent(`POSITION;${this.id};${this.position.RawPositions}`);
            }
        };
    }

    private collectStats() {
        const interval = setInterval(async () => {
            try {
                const report = await this.connection.getStats();
                const sample: StatSample = {timestamp: Date.now()};
                report.forEach(entry => {
                    if (entry.type === "inbound-rtp" && entry.kind === "audio") {
                        sample.packetsLost = entry.packetsLost;
                        sample.packetsReceived = entry.packetsReceived;
                        sample.jitter = entry.jitter;
                    }
                    if (entry.type === "outbound-rtp" && entry.kind === "audio") {
                        sample.packetsSent = entry.packetsSent;
                        sample.bytesSent = entry.bytesSent;
                    }
                    if (entry.type === "candidate-pair" && entry.nominated === true) {
                        sample.rtt = entry.currentRoundTripTime;
                        sample.availableOutgoingBitrate = entry.availableOutgoingBitrate;
                    }
                });
                this.stats.push(sample);
            } catch (e) {
                console.error(e);
            }
        }, 1000);
        this.cleanups.push(() => clearInterval(interval));
    }
}

/**
 * How loud a voice is at the distance, 0..1, following the panner's distance model
 */
export function loudnessAt(panner: PannerNode, distance: number): number {
    const {refDistance: ref, maxDistance: max, rolloffFactor: rolloff, distanceModel} = panner;
    const d = Math.max(distance, ref);
    let gain: number;
    if (distanceModel === "linear") {
        gain = 1 - rolloff * (Math.min(d, max) - ref) / (max - ref);
    } else if (distanceModel === "inverse") {
        gain = ref / (ref + rolloff * (d - ref));
    } else {
        gain = Math.pow(d / ref, -rolloff);
    }
    return Math.max(0, Math.min(1, gain));
}

/**
 * Moves the listener (us) and the panner (them) to the game positions, smoothed so movement sounds
 * continuous even with infrequent position updates
 */
function placeInSpace(audioCtx: AudioContext, panner: PannerNode, local: Position, peer: Position) {
    const t = audioCtx.currentTime;
    const listener = audioCtx.listener;

    function smooth(param: AudioParam, value: number) {
        param.cancelScheduledValues(t);
        param.setValueAtTime(param.value, t);
        param.setTargetAtTime(value, t, 0.08);
    }

    if (listener.positionX) {
        smooth(listener.positionX, local.x);
        smooth(listener.positionY, local.y);
        smooth(listener.positionZ, local.z);
    } else {
        (listener as any).setPosition?.(local.x, local.y, local.z);
    }

    if (listener.forwardX) {
        smooth(listener.forwardX, local.heading.x);
        smooth(listener.forwardY, local.heading.y);
        smooth(listener.forwardZ, local.heading.z);
    } else {
        (listener as any).setOrientation?.(local.heading.x, local.heading.y, local.heading.z, 0, 1, 0);
    }

    // someone without a game position plays at full volume: put them where the listener is
    const source = peer.PositionFormat ? peer : local;
    smooth(panner.positionX, source.x);
    smooth(panner.positionY, source.y);
    smooth(panner.positionZ, source.z);
}
