import type {Signaling} from "./signaling";
import {UIManager} from "../ui/ui-manager";
import {Priority, Status} from "../ui/status";
import {HandleUserDisconnect, useQueuedCandidates} from "./handlers";
import {InitPeerConnection} from "../audio/peer-connection";

import type {ServerToClientEvents} from "../../../shared/protocol";

type Handlers = {
    [E in keyof ServerToClientEvents]: (signaling: Signaling, ...args: Parameters<ServerToClientEvents[E]>) => void | Promise<void>
};

/**
 * The handlers of every event the signaling server sends
 */
const eventHandlers: Handlers = {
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
            signaling.rejoin();
        }
    },

    roomConnected: (signaling, data) => {
        // in a room the client no longer wants (the join was cancelled): leave it again
        if (!signaling.takeJoinReply(data.joinId)) {
            signaling.Send("roomLeave");
            return;
        }
        UIManager.onJoined(data.memberCount || 1, data.roomID);
    },

    userDisconnected: (signaling, data) => {
        HandleUserDisconnect(signaling, data.id);
    },

    joinRefused: (signaling, data) => {
        // the answer to a cancelled or superseded join
        if (!signaling.takeJoinReply(data.joinId)) return;
        console.warn("Join refused: " + data.message);
        // a refused (re)join must not be retried automatically
        signaling.joinPayload = null;
        UIManager.onServerError(data.message ?? "Something went wrong");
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
 * Binds every handler to the signaling socket. A failing handler is logged and never breaks the others.
 */
export function bindSignalingEvents(signaling: Signaling) {
    for (const [name, handler] of Object.entries(eventHandlers) as [keyof ServerToClientEvents, (signaling: Signaling, data?: unknown) => void | Promise<void>][]) {
        signaling.socket.on(name, (async (data?: unknown) => {
            try {
                await handler(signaling, data);
            } catch (e) {
                console.error(`handling signaling event ${name} failed:`, e);
            }
        }) as never);
    }
}
