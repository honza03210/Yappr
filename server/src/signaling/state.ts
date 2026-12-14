import type {RoomSummary, YapprSocket as Socket} from "./types.js";

export type RoomMember = { username: string, pfpUrl: string };

export type Room = {
    /** the name as the first person typed it; rooms are found by roomKey(), ignoring case */
    name: string,
    members: Map<string, RoomMember>,
    // argon2 hash of the room password - a promise, so that it is registered synchronously by the
    // creator and concurrent joiners wait for it instead of racing to set their own password
    passwordHash: Promise<string | null>,
    // rooms with a password are private - they are not shown in the public room list
    listed: boolean,
};

/** Room names ignore case and Unicode composition: "Castle" and "castle" are the same room */
export function roomKey(roomId: string): string {
    return roomId.normalize("NFC").toLowerCase();
}

/**
 * All signaling state. Maps are used instead of plain objects so that user-controlled keys
 * like "__proto__" or "constructor" cannot reach the object prototype.
 */
export class RoomState {
    rooms = new Map<string, Room>();

    /** socketID -> roomID for sockets that are currently in a room */
    socketRooms = new Map<string, string>();

    /** called whenever a room opens, closes or changes size - the open rooms list must be re-sent */
    onRoomsChanged: () => void = () => {};

    /** The rooms anyone may see: open ones (no password) with people in them */
    listedRooms(): RoomSummary[] {
        return [...this.rooms.values()]
            .filter(room => room.listed && room.members.size > 0)
            .map(room => ({roomID: room.name, numberOfUsers: room.members.size}));
    }

    roomOf(socket: Socket): Room | undefined {
        const roomId = this.socketRooms.get(socket.id);
        return roomId === undefined ? undefined : this.rooms.get(roomId);
    }

    inSameRoom(socket: Socket, destId: string): boolean {
        const room = this.roomOf(socket);
        return room !== undefined && room.members.has(destId);
    }

    deleteRoomIfEmpty(roomId: string): void {
        const room = this.rooms.get(roomId);
        if (room && room.members.size === 0) {
            this.rooms.delete(roomId);
            console.log(`[${roomId}] deleted`);
        }
    }

    /**
     * Cleans up state when a user leaves or disconnects, broadcasts to remaining peers.
     */
    handleUserRoomDisconnected(socket: Socket): void {
        const roomId = this.socketRooms.get(socket.id);
        if (roomId === undefined) return;
        this.socketRooms.delete(socket.id);

        const room = this.rooms.get(roomId);
        if (!room) return;
        room.members.delete(socket.id);
        console.log(`[${roomId}]: ${socket.id} left`);

        this.onRoomsChanged();
        if (room.members.size === 0) {
            this.deleteRoomIfEmpty(roomId);
            return;
        }
        socket.broadcast.to(roomId).emit("userDisconnected", {id: socket.id});
    }
}
