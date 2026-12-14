import {io} from "socket.io-client";
import {UIManager} from "./ui/ui-manager";
import {ClientPositions} from "./position/client-positions";
import {Session, type SignalingSocket} from "./call/session";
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

const socket: SignalingSocket = io(ServerConfig.url, {
    transports: ['websocket', 'polling'],
    withCredentials: true,
});
// connection statistics are collected only when the page is opened with the "stats" parameter
const session = new Session(socket, clientPositions, getUrlParam("stats") !== null);

UIManager.Bind(session);
UIManager.PrefillFieldsFromUrl();

// "autojoin" (any value except "false"/"0") joins the room right away - used by game integrations
const autoJoin = getUrlParam("autojoin");
if (autoJoin !== null && autoJoin !== "false" && autoJoin !== "0") {
    UIManager.AutoJoin();
}
