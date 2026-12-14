import type {Server, Socket} from "socket.io";
import type {ClientToServerEvents, ServerToClientEvents} from "../../../shared/protocol.js";

export type * from "../../../shared/protocol.js";

/** Per-socket server state */
export interface SocketData {
    /** a join of this socket is being processed */
    joining?: boolean;
    /** roomLeave arrived while the join was being processed: don't let it finish */
    leaveRequested?: boolean;
}

export type YapprServer = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
export type YapprSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
