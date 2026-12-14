import type {Server as HttpServer} from "http";
import {Server} from "socket.io";
import type {YapprServer} from "./types.js";
import {allowedOrigins, isOriginAllowed} from "../allowed-origins.js";
import {RoomState} from "./state.js";
import {
    handleAnswer,
    handleCandidate,
    handleJoin,
    handleOffer,
    handleRoomLeave,
    listRooms,
    LOBBY,
} from "./handlers.js";
import {KeyedRateLimiter, TokenBucket} from "./rate-limit.js";
import {clientIp} from "./client-ip.js";

// new connections per IP: burst of 20 (LAN parties behind one NAT), then one every 2 seconds
const connectionLimiter = new KeyedRateLimiter(20, 0.5);

// events per socket: burst of 100 (ICE candidates come in bursts), then 20 per second
const EVENT_BURST = 100;
const EVENTS_PER_SECOND = 20;
// a socket that keeps flooding after being throttled gets disconnected
const MAX_DROPPED_EVENTS = 200;

/**
 * Binds all the needed events for basic signaling.
 */
export function signaling(server: HttpServer) {
    const io: YapprServer = new Server(server, {
        cors: {
            origin: allowedOrigins,
            methods: ["GET", "POST"],
            credentials: true,
        },
        // SDPs are a few KB, nothing legitimate comes close to this
        maxHttpBufferSize: 100_000,
        // the cors option above only covers HTTP long-polling - this also checks websocket connections,
        // so other websites can't use this server (and its TURN quota) from their pages
        allowRequest: (req, callback) => {
            const fromLocalProxy = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
            const forwardedHost = req.headers["x-forwarded-host"];
            const host = (fromLocalProxy && typeof forwardedHost === "string" ? forwardedHost : undefined) ?? req.headers.host;
            const allowed = isOriginAllowed(req.headers.origin, host);
            if (!allowed) console.warn(`rejected connection from origin ${req.headers.origin}`);
            callback(null, allowed);
        },
    });

    io.engine.on("connection_error", (err) => {
        console.error("socket io engine error", {
            code: err.code,
            message: err.message,
        });
    });

    io.use((socket, next) => {
        if (connectionLimiter.tryTake(clientIp(socket))) next();
        else next(new Error("Too many connections"));
    });

    const state = new RoomState();
    // changes come in bursts (a room filling up): send the lobby one list per burst
    let lobbyUpdate: ReturnType<typeof setTimeout> | undefined;
    state.onRoomsChanged = () => {
        lobbyUpdate ??= setTimeout(() => {
            lobbyUpdate = undefined;
            io.to(LOBBY).emit("listRooms", {roomsList: state.listedRooms()});
        }, 200);
    };

    io.on("connection", socket => {
        const bucket = new TokenBucket(EVENT_BURST, EVENTS_PER_SECOND);
        let dropped = 0;
        socket.use((_packet, next) => {
            if (bucket.tryTake()) {
                next();
                return;
            }
            // the packet is silently dropped (calling next(err) would emit an "error" event server-side)
            if (++dropped > MAX_DROPPED_EVENTS) socket.disconnect(true);
        });

        socket.emit("connected");
        void socket.join(LOBBY);
        listRooms(state, socket);
        socket.on("listRooms", () => listRooms(state, socket));

        socket.on("join", data => handleJoin(state, socket, data));
        socket.on("offer", payload => handleOffer(state, io, socket, payload));
        socket.on("answer", payload => handleAnswer(state, io, socket, payload));
        socket.on("candidate", payload => handleCandidate(state, io, socket, payload));
        socket.on("roomLeave", () => handleRoomLeave(state, socket));
        socket.on("disconnect", () => state.handleUserRoomDisconnected(socket));
    });
}
