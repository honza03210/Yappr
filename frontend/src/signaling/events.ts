import type {Signaling} from "./signaling";
import {RECONNECTING_MESSAGE, UIManager} from "../ui/ui-manager";
import {HandleUserDisconnect, useQueuedCandidates} from "./handlers";
import {InitPeerConnection} from "../audio/peer-connection";

type EventHandler = (signaling: Signaling, data: any) => void | Promise<void>;

/**
 * The handlers of events signaling may receive
 */
const eventHandlers: { [name: string]: EventHandler } = {
    connected: async (signaling) => {
        console.log("Successfully connected to the signaling server");
        if (UIManager.appUI.errorMsgLabel.innerText === RECONNECTING_MESSAGE) {
            UIManager.appUI.errorMsgLabel.innerText = "";
        }
        // reconnected after losing the signaling server: the server gave us a new id and forgot us,
        // so drop the old peer connections and rejoin - the peers reconnect to the new id
        if (signaling.joinPayload) {
            console.log("Rejoining the room after reconnecting to the signaling server");
            for (const id of Object.keys(signaling.peerConnections!)) {
                await HandleUserDisconnect(id, signaling.peerConnections!, signaling.clientPositions, signaling);
            }
            for (const id of Object.keys(signaling.IceCandidateQueue!)) {
                delete signaling.IceCandidateQueue![id];
            }
            signaling.Send({type: "join", payload: signaling.joinPayload});
        }
    },

    roomConnected: (signaling, data) => {
        UIManager.inRoom = true;
        UIManager.EnableDisconnectButton(signaling);
    },

    userDisconnected: async (signaling, data) => {
        await HandleUserDisconnect(data.id, signaling.peerConnections!, signaling.clientPositions, signaling);
    },

    error: (signaling, data) => {
        console.error("Error: " + data.message);
        UIManager.appUI.errorMsgLabel.innerText = data.message;
        // a failed (re)join must not be retried automatically
        signaling.joinPayload = null;
        UIManager.EnableJoinButton(signaling.peerConnections!, signaling.peerPositions!, signaling.clientPositions!, signaling);
    },

    listRooms: (_, data) => {
        UIManager.updateRoomsList(data.roomsList);
    },

    getCandidate: (signaling, data) => {
        const peerConnections = signaling.peerConnections!;
        const queue = signaling.IceCandidateQueue!;
        if (!peerConnections[data.id]) {
            console.error("getCandidate: no peer connection for", data.id);
            return;
        }
        if (queue[data.id] && queue[data.id]!.popped) {
            peerConnections[data.id]!.addIceCandidate(new RTCIceCandidate(data.candidate.candidate)).then(r => {
            });
            return;
        } else if (!queue[data.id]) {
            queue[data.id] = {popped: false, queue: []};
        }
        queue[data.id]!.queue.push(data.candidate);
    },

    listUsers: (signaling, data) => {
        // could be used for reestablishing connections that failed, right now it would only put
        // a strain on the overloaded TURN server, which is the only reason, why some connections
        // failed
    },

    getOffer: async (signaling, data) => {
        await signaling.credentialsReady;
        const existing = signaling.peerConnections![data.id];
        if (existing) {
            // renegotiation of an existing connection (ICE restart)
            await existing.CreateAnswer(signaling, data.sdp, data.id);
            return;
        }
        await InitPeerConnection(signaling, data.id, signaling.peerConnections!, signaling.peerPositions!, signaling.clientPositions!, false, data.username, data.pfpUrl);
        await signaling.peerConnections![data.id].CreateAnswer(signaling, data.sdp, data.id);
        await useQueuedCandidates(signaling.peerConnections!, signaling.IceCandidateQueue, data.id);
    },

    getAnswer: async (signaling, data) => {
        const pc = signaling.peerConnections![data.id];
        if (!pc) {
            console.warn("getAnswer: no peer connection for", data.id);
            return;
        }
        // answers both the initial offer and ICE restart offers
        if (pc.signalingState === "have-local-offer") {
            await pc.setRemoteDescription(data.sdp);
            await useQueuedCandidates(signaling.peerConnections!, signaling.IceCandidateQueue, data.id);
        }
    },

    PeerJoined: async (signaling, data) => {
        await signaling.credentialsReady;
        if (signaling.peerConnections![data.id]) {
            console.error("peer already connected");
            return;
        }
        await InitPeerConnection(signaling, data.id, signaling.peerConnections!, signaling.peerPositions!, signaling.clientPositions!, true, data.username, data.pfpUrl);
        await signaling.peerConnections![data.id].CreateOffer(signaling, data.id);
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
    if (signaling.peerConnections == null || signaling.IceCandidateQueue == null) {
        console.error("Skipping signaling event handling: ", signaling.peerConnections, signaling.IceCandidateQueue);
        return;
    }
    const handler = eventHandlers[eventName];
    if (!handler) {
        console.error("Undefined message received: ", eventName, eventData);
        return;
    }
    await handler(signaling, eventData);
}