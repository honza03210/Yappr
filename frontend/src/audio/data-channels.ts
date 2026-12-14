import {ClientPositions, finiteOrZero, Position} from "../position/client-positions";
import type {Signaling} from "../signaling/signaling";

/**
 * Binding positions data stream to actual position objects to read from
 * @param dc
 * @param id
 * @param clientPositions
 * @param peerPositions
 * @constructor
 */
export function BindPositionsChannel(dc: RTCDataChannel, id: string, clientPositions: ClientPositions, peerPositions: {
    [p: string]: Position
}, signaling: Signaling) {
    // GAME_EVENT messages from the game are forwarded to this channel by ClientPositions
    // (a single listener there survives reconnections of the game websocket)
    clientPositions.gameEventChannels.add(dc);

    let positionsInterval: number | undefined;
    const stop = () => {
        clearInterval(positionsInterval);
        positionsInterval = undefined;
        clientPositions.gameEventChannels.delete(dc);
    };
    dc.addEventListener("close", stop);
    signaling.addPeerCleanup(id, stop);

    function startPositionsLoop() {
        if (positionsInterval !== undefined) return;
        peerPositions[id] ??= new Position();
        let lastPosition = "";
        // only changed positions are sent, at most every 50 ms
        positionsInterval = window.setInterval(() => {
            if (dc.readyState !== "open") {
                if (dc.readyState === "closed") stop();
                return;
            }
            if (lastPosition != clientPositions.RawPositions) {
                dc.send(clientPositions.PositionFormat + ";" + clientPositions.RawPositions);
                lastPosition = clientPositions.RawPositions;
            }
        }, 50);
    }

    dc.addEventListener("open", startPositionsLoop);
    if (dc.readyState === "open") {
        startPositionsLoop();
    }

    // a peer's GAME_EVENTs go straight into the local game - limit how much and how often
    const gameEventBudget = {tokens: GAME_EVENT_BURST, last: Date.now()};

    dc.onmessage = (event: MessageEvent) => {
        // everything from a peer is untrusted input
        if (typeof event.data !== "string" || event.data.length > MAX_PEER_MESSAGE_LENGTH) return;
        const data = event.data.split(";");
        const format = data[0];

        if (format == "GAME_EVENT") {
            const now = Date.now();
            gameEventBudget.tokens = Math.min(GAME_EVENT_BURST, gameEventBudget.tokens + (now - gameEventBudget.last) / 1000 * GAME_EVENTS_PER_SECOND);
            gameEventBudget.last = now;
            if (gameEventBudget.tokens < 1) return;
            gameEventBudget.tokens--;
            clientPositions.Send(event.data);
            return;
        }

        // position message: "FORMAT;x;y;z;pitch;yaw"
        if (!/^[\w-]{1,32}$/.test(format)) return;
        const [x, y, z, pitch, yaw] = data.slice(1, 6).map(finiteOrZero);
        const position = (peerPositions[id] ??= new Position());
        position.PositionFormat = format;
        // rebuilt from the parsed numbers, so a peer can't inject extra fields into messages for the game
        position.RawPositions = [x, y, z, pitch, yaw].join(";");
        // Minecraft is the only format that doesn't need to transform the coordinates in the game
        // In the future, all games will need to transform the positions themselves, as keeping format
        // converters here just is not sustainable
        position.x = x;
        position.y = y;
        position.z = format == "mc" ? -z : z;
        position.pitch = pitch;
        position.yaw = yaw;

        if (clientPositions.sendPeerPositionsBack) {
            clientPositions.SendServerEvent(`POSITION;${id};${position.RawPositions}`);
        }
    }
}

const MAX_PEER_MESSAGE_LENGTH = 4096;
const GAME_EVENT_BURST = 40;
const GAME_EVENTS_PER_SECOND = 20;

