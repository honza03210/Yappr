import {Signaling} from "../signaling/signaling";
import {CreatePeerUI, UIManager} from "../ui/ui-manager";
import {ClientPositions, Position} from "../position/client-positions";
import {BindPositionsChannel} from "./data-channels";
import {StatSample} from "./stat-sample";
import {HandleNewReceivedStream} from "./stream-handling";

/**
 * Class taking care of the connection between the peers - used to abstract Offer/Answer exchange
 */
export class PeerConnection extends RTCPeerConnection {
    private restartAttempts = 0;
    private restartTimer: number | undefined;

    async CreateOffer(signaling: Signaling, destID: string, iceRestart = false) {
        try {
            const sdp = await this.createOffer({offerToReceiveAudio: true, offerToReceiveVideo: false, iceRestart});
            await this.setLocalDescription(sdp);
            signaling.Send({type: "offer", payload: {dest: destID, sdp: sdp, pfpUrl: UIManager.pfpUrl}});
        } catch (error) {
            console.error(error);
        }
    }

    /**
     * Answers an offer - both the initial one and later renegotiations (ICE restarts)
     */
    async CreateAnswer(signaling: Signaling, sdp: string | RTCSessionDescription, destID: string) {
        try {
            await this.setRemoteDescription(<RTCSessionDescriptionInit>sdp);
            const answer = await this.createAnswer();
            await this.setLocalDescription(answer);
            signaling.Send({type: "answer", payload: {dest: destID, sdp: answer}});
        } catch (error) {
            console.error(error);
        }
    }

    /**
     * Recovers a failed or long-disconnected connection with an ICE restart (new candidates, possibly via TURN).
     * Only the side that sent the original offer restarts, so both peers never send offers at once.
     */
    EnableIceRestart(signaling: Signaling, destID: string) {
        const isBroken = () => this.iceConnectionState === "failed" || this.iceConnectionState === "disconnected";
        const schedule = (delay: number) => {
            if (this.restartTimer !== undefined) return;
            this.restartTimer = window.setTimeout(async () => {
                this.restartTimer = undefined;
                if (!isBroken() || this.signalingState === "closed") return;
                if (this.restartAttempts >= MAX_ICE_RESTARTS) {
                    console.warn(`giving up on connection to ${destID} after ${MAX_ICE_RESTARTS} ICE restarts`);
                    return;
                }
                this.restartAttempts++;
                console.log(`ICE restart #${this.restartAttempts} for ${destID}`);
                await this.CreateOffer(signaling, destID, true);
                // if the restart didn't help, no new state change may come - check again later
                schedule(ICE_RESTART_CHECK_MS * this.restartAttempts);
            }, delay);
        };

        this.addEventListener("iceconnectionstatechange", () => {
            switch (this.iceConnectionState) {
                case "connected":
                case "completed":
                    this.restartAttempts = 0;
                    window.clearTimeout(this.restartTimer);
                    this.restartTimer = undefined;
                    break;
                case "failed":
                    schedule(0);
                    break;
                case "disconnected":
                    // often recovers by itself (brief network hiccup), give it a moment
                    schedule(ICE_DISCONNECTED_GRACE_MS);
                    break;
            }
        });
    }

    override close() {
        window.clearTimeout(this.restartTimer);
        this.restartTimer = undefined;
        super.close();
    }
}

const MAX_ICE_RESTARTS = 5;
const ICE_DISCONNECTED_GRACE_MS = 5000;
const ICE_RESTART_CHECK_MS = 10000;

/**
 * Handles the init. of the PeerConnection - Getting audio, setting up the visualization, binding ICE exchange events and data streams
 * @param signaling
 * @param id
 * @param peerConnections
 * @param peerPositions
 * @param clientPositions
 * @param offer
 * @param username
 * @param pfpUrl
 * @constructor
 */
export async function InitPeerConnection(signaling: Signaling, id: string, peerConnections: {
    [p: string]: PeerConnection
}, peerPositions: {
    [p: string]: Position
}, clientPositions: ClientPositions, offer: boolean, username: string, pfpUrl: string) {
    if (id in peerConnections) {
        console.error("id already in peer connections")
        return;
    }

    let peerConnection: PeerConnection = new PeerConnection({
        iceServers: signaling.IceServers,
        iceTransportPolicy: "all"
    });
    signaling.peerRunningIntervals[id] = [];
    clientPositions.SendServerEvent(`PLAYER_JOIN;${username};${id}`);
    try {
        let [remoteAudio, remoteVideo] = CreatePeerUI(id, pfpUrl, username);
        let stream = UIManager.appUI.localAudioStream!

        stream.getTracks().forEach(track => {
            peerConnection.addTrack(track, stream);
        });

        // Positions data stream init.
        if (offer) {
            let dc = peerConnection.createDataChannel("positions", {ordered: false, maxRetransmits: 0});
            BindPositionsChannel(dc, id, clientPositions, peerPositions);
        } else {
            peerConnection.ondatachannel = (e) => {
                if (e.channel.label == "positions") {
                    let dc = e.channel;
                    BindPositionsChannel(dc, id, clientPositions, peerPositions);
                }
            };
        }

        peerConnection.onicecandidate = e => {
            if (e.candidate === null) return;
            signaling.Send({
                payload: {
                    dest: id, candidate: e.candidate
                }, type: "candidate"
            })
        };

        peerConnection.oniceconnectionstatechange = () => {
            console.log(`ICE connection to ${id}: ${peerConnection.iceConnectionState}`);
        };
        if (offer) {
            peerConnection.EnableIceRestart(signaling, id);
        }

        let pannerInterval: number | undefined;
        peerConnection.ontrack = async ev => {
            pannerInterval = HandleNewReceivedStream(ev.streams[0], remoteAudio, remoteVideo, id, clientPositions, peerPositions, signaling);
        };

        // uncomment the following line to enable statistics gathering
        // Download Stats button has to be enabled as well
        // InitStatsInterval(signaling, peerConnection, id);

    } catch (e) {
        console.error(e);
    }
    peerConnections[id] = peerConnection;
}

function InitStatsInterval(signaling: Signaling, peerConnection: PeerConnection, id: string) {
    const statsInterval = setInterval(async () => {
        try {
            const stats = await peerConnection.getStats();

            let sample: StatSample = {
                timestamp: Date.now(),
            };

            stats.forEach(report => {
                if (report.type === "inbound-rtp" && report.kind === "audio") {
                    sample.packetsLost = report.packetsLost;
                    sample.packetsReceived = report.packetsReceived;
                    sample.jitter = report.jitter;
                }
                if (report.type === "outbound-rtp" && report.kind === "audio") {
                    sample.packetsSent = report.packetsSent;
                    sample.bytesSent = report.bytesSent;
                }
                if (report.type === "candidate-pair" && report.nominated === true) {
                    sample.rtt = report.currentRoundTripTime;
                    sample.availableOutgoingBitrate = report.availableOutgoingBitrate;
                }
            });

            if (!signaling.peerStats![id]) {
                signaling.peerStats![id] = [];
            }
            signaling.peerStats![id].push(sample);
        } catch (e: any) {
            console.error(e);
        }
    }, 1000);
    signaling.peerRunningIntervals[id].push(statsInterval);
}