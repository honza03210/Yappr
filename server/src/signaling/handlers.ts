import type {YapprServer as Server, YapprSocket as Socket} from "./types.js";
import argon2id from "argon2";
import {type Room, roomKey, RoomState} from "./state.js";
import {sendUserCredentials} from "./credentials.js";
import {ConcurrencyLimiter, KeyedRateLimiter} from "./rate-limit.js";
import {parseCandidate, parseDest, parseJoin, parseSessionDescription} from "./validation.js";
import {clientIp} from "./client-ip.js";

// argon2 is deliberately CPU-heavy: cap how many hashes run at once and how many may wait,
// so a flood of joins can't starve the server regardless of how many IPs it comes from
const hashLimiter = new ConcurrencyLimiter(4, 32);

// every member uploads a separate stream to every other member (full mesh), so large rooms overload
// clients' upload and CPU - beyond this size new joiners are refused
const maxRoomSize = () => Number(process.env.MAX_ROOM_SIZE) || 16;

// join attempts per IP: burst of 10, then one every 3 seconds (slows down password guessing)
const joinLimiter = new KeyedRateLimiter(10, 1 / 3);


/**
 * Emits the current room list to a single socket. With repeat=true, schedules itself to keep
 * the client's room listing fresh while connected.
 */
export function listRooms(state: RoomState, socket: Socket, repeat: boolean): void {
    if (!socket.connected) return;
    socket.emit("listRooms", {
        roomsList: [...state.rooms.entries()]
            .filter(([, room]) => room.listed && room.members.size > 0)
            .map(([, room]) => ({roomID: room.name, numberOfUsers: room.members.size}))
    });
    if (repeat) {
        setTimeout(() => listRooms(state, socket, true), 5000);
    }
}

/**
 * Emits userIDs of others connected to a room to the given socket. Loops while the user is in that room.
 */
export function listUserIDs(state: RoomState, socket: Socket, roomID: string): void {
    const room = state.rooms.get(roomID);
    if (!room || !socket.connected || state.socketRooms.get(socket.id) !== roomID) return;
    socket.emit("listUsers", {selfID: socket.id, userIDs: [...room.members.keys()]});
    setTimeout(() => listUserIDs(state, socket, roomID), 10000);
}

export async function handleJoin(state: RoomState, socket: Socket, data: unknown): Promise<void> {
    if (socket.data.joining || state.socketRooms.has(socket.id)) {
        socket.emit("error", {message: "You are already connected to a room"});
        return;
    }
    const join = parseJoin(data);
    if (!join) {
        socket.emit("error", {message: "Invalid join request"});
        return;
    }
    if (!joinLimiter.tryTake(clientIp(socket))) {
        socket.emit("error", {message: "Too many join attempts, wait a moment"});
        return;
    }

    const {name, password, pfpUrl} = join;
    const roomId = roomKey(join.roomId);
    socket.data.joining = true;
    let room: Room | undefined;
    try {
        room = state.rooms.get(roomId);
        let hash: string | null;
        if (!room) {
            // room doesn't exist -> create it now (synchronously), its password is set by this first user
            room = {name: join.roomId, members: new Map(), passwordHash: hashLimiter.run(() => argon2id.hash(password)), listed: password === ""};
            state.rooms.set(roomId, room);
            hash = await room.passwordHash;
        } else {
            // room exists -> try to join with the received password
            hash = await room.passwordHash;
            if (hash !== null) {
                const valid = await hashLimiter.run(() => argon2id.verify(hash!, password));
                if (valid === null) {
                    hash = null;
                } else if (!valid) {
                    socket.emit("error", {message: "Invalid password"});
                    return;
                }
            }
        }
        if (hash === null) {
            socket.emit("error", {message: "Server is busy, try again in a moment"});
            return;
        }
        // state may have changed while hashing
        if (!socket.connected) return;
        if (state.rooms.get(roomId) !== room) {
            socket.emit("error", {message: "Room was closed, try again"});
            return;
        }
        if (room.members.size >= maxRoomSize()) {
            socket.emit("error", {message: `Room is full (max ${maxRoomSize()} people)`});
            return;
        }

        room.members.set(socket.id, {username: name, pfpUrl});
        state.socketRooms.set(socket.id, roomId);
        await socket.join(roomId);

        socket.broadcast.to(roomId).emit("PeerJoined", {id: socket.id, username: name, pfpUrl});
        socket.emit("roomConnected", {selfID: socket.id, roomID: room.name, memberCount: room.members.size});
        await sendUserCredentials(socket, name);
        setTimeout(() => listUserIDs(state, socket, roomId), 5000);
    } catch (err) {
        console.error("join failed:", err);
        socket.emit("error", {message: "Join failed"});
    } finally {
        socket.data.joining = false;
        // the creator may have failed or disconnected before being added to the room
        if (room) state.deleteRoomIfEmpty(roomId);
    }
}

export function handleOffer(state: RoomState, io: Server, socket: Socket, payload: unknown): void {
    const dest = parseDest(payload);
    const sdp = parseSessionDescription((payload as { sdp?: unknown })?.sdp, "offer");
    if (!dest || !sdp || !state.inSameRoom(socket, dest)) return;
    const sender = state.roomOf(socket)!.members.get(socket.id)!;
    io.to(dest).emit("getOffer", {
        id: socket.id,
        sdp,
        username: sender.username,
        pfpUrl: sender.pfpUrl,
    });
}

export function handleAnswerAck(state: RoomState, io: Server, socket: Socket, payload: unknown): void {
    const dest = parseDest(payload);
    if (!dest || !state.inSameRoom(socket, dest)) return;
    io.to(dest).emit("getAnswerAck", {id: socket.id});
}

export function handleAnswer(state: RoomState, io: Server, socket: Socket, payload: unknown): void {
    const dest = parseDest(payload);
    const sdp = parseSessionDescription((payload as { sdp?: unknown })?.sdp, "answer");
    if (!dest || !sdp || !state.inSameRoom(socket, dest)) return;
    io.to(dest).emit("getAnswer", {id: socket.id, sdp});
}

export function handleCandidate(state: RoomState, io: Server, socket: Socket, payload: unknown): void {
    const dest = parseDest(payload);
    const candidate = parseCandidate((payload as { candidate?: unknown })?.candidate);
    if (!dest || !candidate || !state.inSameRoom(socket, dest)) return;
    io.to(dest).emit("getCandidate", {id: socket.id, candidate: {candidate}});
}

export function handleRoomLeave(state: RoomState, socket: Socket): void {
    const roomId = state.socketRooms.get(socket.id);
    if (roomId === undefined) return;
    state.handleUserRoomDisconnected(socket);
    socket.leave(roomId);
}
