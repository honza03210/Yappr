import {UIManager} from "./ui/ui-manager";
import {ClientPositions, Position} from "./position/client-positions";
import {PeerConnection} from "./audio/peer-connection";
import {getUrlParam} from "./configs/url-params";

/**
 * Entry file for the main voice chat client page
 */


UIManager.Initialize();

// the token is (re)sent to the game every time the positions websocket (re)connects
let clientPositions = new ClientPositions(getUrlParam("websocket_address") ?? "ws://localhost:4242", getUrlParam("user_token"));

const peerConnections: { [id: string]: PeerConnection } = {};
const peerPositions: { [id: string]: Position } = {};

await UIManager.EnableInitButton(peerConnections, peerPositions, clientPositions);
UIManager.PrefillFieldsFromUrl();

// "autojoin" (any value except "false"/"0") joins the room right away - used by game integrations and the room list
const autoJoin = getUrlParam("autojoin");
if (autoJoin !== null && autoJoin !== "false" && autoJoin !== "0") {
    UIManager.AutoJoin();
}
