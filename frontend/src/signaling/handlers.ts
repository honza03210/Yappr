import {Signaling} from "./signaling";
import {UIManager} from "../ui/ui-manager";


/**
 * Called when the user requests to join a room - sends the join request built from the form
 * @param signaling
 */
export function RoomJoin(signaling: Signaling) {
    signaling.IceCandidateQueue = {};

    let username = UIManager.appUI.nameInput.value != "" ? UIManager.appUI.nameInput.value : `user-${Math.random().toString(36).substring(2, 10)}`;
    UIManager.appUI.nameInput.value = username;
    UIManager.appUI.nameInput.dispatchEvent(new Event("change"));

    signaling.joinPayload = {
        roomId: UIManager.appUI.roomIDInput.value,
        name: username,
        password: UIManager.appUI.passwordInput.value,
        pfpUrl: UIManager.pfpUrl
    };
    signaling.Send({payload: signaling.joinPayload, type: "join"});
}


/**
 * Cleans up after a peer disconnects
 * @param signaling
 * @param userID
 * @param announce whether to tell the user that this person left
 */
export function HandleUserDisconnect(signaling: Signaling, userID: string, announce = true) {
    UIManager.removePeer(userID, announce);
    const peerConnection = signaling.peerConnections[userID];
    if (peerConnection) {
        peerConnection.close();
        delete signaling.peerConnections[userID];
    }
    delete signaling.IceCandidateQueue[userID];
    signaling.runPeerCleanups(userID);
    signaling.clientPositions.SendServerEvent(`PLAYER_LEFT;${userID}`);
    // position messages may still be in flight for a moment
    setTimeout(() => {
        if (!signaling.peerConnections[userID]) {
            delete signaling.peerStats[userID];
            delete signaling.peerPositions[userID];
        }
    }, 180);
}


/**
 * Applies the ICE candidates received before the peer connection was ready to process them;
 * candidates arriving from now on are applied directly
 * @param signaling
 * @param id
 */
export async function useQueuedCandidates(signaling: Signaling, id: string) {
    const queued = signaling.IceCandidateQueue[id]?.queue ?? [];
    signaling.IceCandidateQueue[id] = {popped: true, queue: []};
    for (const cand of queued) {
        await signaling.peerConnections[id]?.addIceCandidate(new RTCIceCandidate(cand.candidate));
    }
}
