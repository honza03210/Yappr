import {Position, readPosition} from "./position";

export {Position} from "./position";

const RECONNECT_MIN_DELAY_MS = 1000;
const RECONNECT_MAX_DELAY_MS = 10000;
// with no game address given, a game may never come: knock rarely (every failed try is a console error)
const PATIENT_MIN_DELAY_MS = 5000;
const PATIENT_MAX_DELAY_MS = 60000;

/**
 * Connects to specified websocket (or window), binds onopen, onmessage, onclose, onerror
 * @param communicator websocket | window to connect
 * The data sent to the communicator has to be in the string format "format;x;y;z;pitch;yaw"
 * If the communicator receives message "GAME_EVENT;*" it will forward this whole message to the connected peers
 * When a peer receives such message, it will forward it to the communicator
 * this can be used to create simple arbitrary data exchange between two connected peers
 */
export class ClientPositions extends Position {
    communicator: WebSocket | Window | null = null;
    parentWindow: Window | null = null;
    sendPeerPositionsBack: boolean = false;
    address: string | null = null;
    /** data channels of all connected peers, GAME_EVENT messages from the game are forwarded to them */
    gameEventChannels = new Set<RTCDataChannel>();
    /** called when positions start or stop arriving from the game */
    onLinkChange: (linked: boolean) => void = () => {};
    private readonly token: string | null;
    private readonly minDelay: number;
    private readonly maxDelay: number;
    private reconnectDelay: number;

    /**
     * @param patient retry slowly: used when the page wasn't given a game address and only guesses the default
     */
    constructor(communicator: string | Window, token: string | null = null, patient = false) {
        super();
        this.token = token;
        this.minDelay = patient ? PATIENT_MIN_DELAY_MS : RECONNECT_MIN_DELAY_MS;
        this.maxDelay = patient ? PATIENT_MAX_DELAY_MS : RECONNECT_MAX_DELAY_MS;
        this.reconnectDelay = this.minDelay;
        if (typeof communicator === "string") {
            this.address = communicator;
            this.connect();
        } else {
            this.communicator = window;
            this.parentWindow = communicator;
            this.BindWebSocketMessages(window);
        }
    }

    private connect() {
        const socket = new WebSocket(this.address!);
        this.communicator = socket;
        this.BindWebSocketMessages(socket);
    }

    /**
     * Sends the data string to the communicator
     * @param data
     * @constructor
     */
    public Send(data: string) {
        if (!this.communicator) {
            return;
        }

        if (this.communicator instanceof WebSocket && this.communicator.readyState == WebSocket.OPEN) {
            this.communicator.send(data)
        } else if (this.communicator instanceof Window) {
            this.parentWindow!.postMessage(data, "*");
        }
    }

    /**
     * Sends the data string to the communicator with the 'SERVER_EVENT' format
     * @param data
     * @constructor
     */
    SendServerEvent(data: string) {
        this.Send("SERVER_EVENT;" + data);
    }


    /**
     * Binds basic open, message, close end error events of the communicator - on message will fill its position
     * Special SERVER and GAME events are also transmitted and handled -> can be used as a networking layer for some arbitrary data exchange
     * When the websocket closes, it reconnects with exponential backoff (the game may have been restarted)
     * @constructor
     */
    BindWebSocketMessages(communicator: WebSocket | Window) {
        communicator.addEventListener("open", () => {
            console.log("Positions Connection opened");
            this.reconnectDelay = this.minDelay;
            // the game needs the token on every (re)connection to know which player this is
            if (this.token !== null) this.Send(JSON.stringify({token: this.token}));
        });

        communicator.addEventListener("message", (event: any) => {
            // a window may receive unrelated postMessages - only strings from the embedding page are ours
            if (typeof event.data !== "string" || !event.data) {
                return;
            }
            if (this.parentWindow && event.source !== this.parentWindow) {
                return;
            }
            let data: string[] = event.data.split(";");

            if (data[0] == "GAME_EVENT") {
                for (const dc of this.gameEventChannels) {
                    if (dc.readyState === "open") dc.send(event.data);
                    else if (dc.readyState === "closed") this.gameEventChannels.delete(dc);
                }
                return;
            }

            if (data[0] == "SERVER_EVENT") {
                switch (data[1]) {
                    case "SEND_PEER_POSITIONS":
                        this.sendPeerPositionsBack = data[2] == "true";
                        break;
                }
                return;
            }

            const linked = this.PositionFormat !== null;
            readPosition(this, data[0], data.slice(1), true);
            if (!linked) this.onLinkChange(true);
        });

        if (!(communicator instanceof WebSocket)) return;

        communicator.addEventListener("error", (error: any) => {
            // expected whenever no game is running; "close" always follows and reconnects, the page shows the link state
            console.debug("Positions WebSocket error:", error);
        });

        communicator.addEventListener("close", () => {
            if (this.communicator !== communicator) return;
            if (this.PositionFormat !== null) {
                this.PositionFormat = null;
                this.onLinkChange(false);
            }
            this.communicator = null;
            setTimeout(() => this.connect(), this.reconnectDelay);
            this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.maxDelay);
        });
    }
}
