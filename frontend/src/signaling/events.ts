import type {Signaling} from "./signaling";
import {UIManager} from "../ui/ui-manager";
import {Priority, Status} from "../ui/status";
import {HandleUserDisconnect, useQueuedCandidates} from "./handlers";
import {InitPeerConnection} from "../audio/peer-connection";

type EventHandler = (signaling: Signaling, data: any) => void | Promise<void>;

/**
 * The handlers of events signaling may receive
 */
const eventHandlers: { [name: string]: EventHandler } = {
    connected: (signaling) => {
        console.log("Successfully connected to the signaling server");
        // reconnected after losing the signaling server: the server gave us a new id and forgot us,
        // so drop the old peer connections and rejoin - the peers reconnect to the new id
        if (signaling.joinPayload) {
            console.log("Rejoining the room after reconnecting to the signaling server");
            for (const id of Object.keys(signaling.peerConnections)) {
                HandleUserDisconnect(signaling, id, false);
            }
            Status.set("connection", "Reconnected to the server, rejoining the room…", Priority.connection, "problem");
            signaling.IceCandidateQueue = {};
            signaling.Send({type: "join", payload: signaling.joinPayload});
        }
    },

    roomConnected: (_, data) => {
        UIManager.onJoined(Number(data?.memberCount) || 1, typeof data?.roomID === "string" ? data.roomID : undefined);
    },

    userDisconnected: (signaling, data) => {
        HandleUserDisconnect(signaling, data.id);
    },

    error: (signaling, data) => {
        console.error("Error: " + data.message);
        // a failed (re)join must not be retried automatically
        if (UIManager.state !== "in-room") signaling.joinPayload = null;
        UIManager.onServerError(String(data?.message ?? "Something went wrong"));
    },

    listRooms: (_, data) => {
        UIManager.updateRoomsList(Array.isArray(data?.roomsList) ? data.roomsList : []);
    },

    getCandidate: async (signaling, data) => {
        const peerConnection = signaling.peerConnections[data.id];
        if (!peerConnection) {
            console.error("getCandidate: no peer connection for", data.id);
            return;
        }
        const queue = (signaling.IceCandidateQueue[data.id] ??= {popped: false, queue: []});
        if (queue.popped) {
            await peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate.candidate));
        } else {
            queue.queue.push(data.candidate);
        }
    },

    listUsers: () => {
        // periodic list of the room's members - not needed, failed connections recover with ICE restarts
    },

    getOffer: async (signaling, data) => {
        await signaling.credentialsReady;
        const existing = signaling.peerConnections[data.id];
        if (existing) {
            // renegotiation of an existing connection (ICE restart)
            await existing.CreateAnswer(signaling, data.sdp, data.id);
            return;
        }
        const peerConnection = InitPeerConnection(signaling, data.id, false, data.username, data.pfpUrl);
        await peerConnection?.CreateAnswer(signaling, data.sdp, data.id);
        await useQueuedCandidates(signaling, data.id);
    },

    getAnswer: async (signaling, data) => {
        const peerConnection = signaling.peerConnections[data.id];
        if (!peerConnection) {
            console.warn("getAnswer: no peer connection for", data.id);
            return;
        }
        // answers both the initial offer and ICE restart offers
        if (peerConnection.signalingState === "have-local-offer") {
            await peerConnection.setRemoteDescription(data.sdp);
            await useQueuedCandidates(signaling, data.id);
        }
    },

    PeerJoined: async (signaling, data) => {
        await signaling.credentialsReady;
        if (signaling.peerConnections[data.id]) {
            console.error("peer already connected");
            return;
        }
        const peerConnection = InitPeerConnection(signaling, data.id, true, data.username, data.pfpUrl);
        await peerConnection?.CreateOffer(signaling, data.id);
    },

    userCredentials: (signaling, data) => {
        signaling.IceServers = data.credentials;
        signaling.notifyCredentialsReady();
    },
};

/**
 * Dispatches the corresponding signaling event
 * @param signaling
 * @param eventName
 * @param eventData
 */
export async function dispatchSignalingEvent(signaling: Signaling, eventName: string, eventData: any) {
    const handler = eventHandlers[eventName];
    if (!handler) {
        console.error("Undefined message received: ", eventName, eventData);
        return;
    }
    try {
        await handler(signaling, eventData);
    } catch (e) {
        console.error(`handling signaling event ${eventName} failed:`, e);
    }
}
