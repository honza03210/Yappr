import {UIManager} from "./ui/ui-manager";
import {ClientPositions, Position} from "./position/client-positions";
import {PeerConnection} from "./audio/peer-connection";

/**
 * Entry file for the main voice chat client page
 */


UIManager.Initialize();

const urlParams = new URLSearchParams(window.location.search);

// the token is (re)sent to the game every time the positions websocket (re)connects
let clientPositions = new ClientPositions(urlParams.get("websocket_address") ?? "ws://localhost:4242", urlParams.get("user_token"));

const peerConnections: { [id: string]: PeerConnection } = {};
const peerPositions: { [id: string]: Position } = {};

await UIManager.EnableInitButton(peerConnections, peerPositions, clientPositions);
UIManager.PrefillFieldsFromUrl();
