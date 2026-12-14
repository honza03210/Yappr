import {io} from "socket.io-client";
import {UIManager} from "./ui/ui-manager";
import {ClientPositions} from "./position/client-positions";
import {Signaling} from "./signaling/signaling";
import {ServerConfig} from "./configs/server-config";
import {getUrlParam} from "./configs/url-params";

/**
 * Entry file for the main voice chat client page
 */

UIManager.Initialize();

// the token is (re)sent to the game every time the positions websocket (re)connects
const gameAddress = getUrlParam("websocket_address");
const clientPositions = new ClientPositions(gameAddress ?? "ws://localhost:4242", getUrlParam("user_token"), gameAddress === null);
clientPositions.onLinkChange = linked => UIManager.setGameLinked(linked);

const signaling = new Signaling(io(ServerConfig.url, {
    transports: ['websocket', 'polling'],
    withCredentials: true,
}), clientPositions);

UIManager.Bind(signaling);
UIManager.PrefillFieldsFromUrl();

// "autojoin" (any value except "false"/"0") joins the room right away - used by game integrations
const autoJoin = getUrlParam("autojoin");
if (autoJoin !== null && autoJoin !== "false" && autoJoin !== "0") {
    UIManager.AutoJoin();
}
