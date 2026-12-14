import {Socket} from "socket.io-client";

export type SignalingMessage = { type: string, payload?: any };
export type SignalingEventHandler = (eventName: string, eventData: any) => void | Promise<void>;

/**
 * Thin wrapper over the Socket.IO connection to the signaling server
 */
export class SignalingTransport {
    private handlerRef: SignalingEventHandler | null = null;

    constructor(public communicator: Socket) {
    }

    /**
     * Sends a message to the signaling server
     * @param message
     */
    send(message: SignalingMessage) {
        this.communicator.emit(message.type, message.payload);
    }

    /**
     * closes the connection to the signaling server
     */
    close() {
        this.communicator.close();
    }

    /**
     * binds the handler of all events the signaling server may send (rebinding replaces the previous handler)
     * @param onEvent
     */
    bindEvents(onEvent: SignalingEventHandler) {
        this.handlerRef = onEvent;
        this.communicator.offAny();
        this.communicator.onAny(async (ev, ...args) => {
            await this.handlerRef?.(ev.toString(), args[0]);
        });
    }
}
