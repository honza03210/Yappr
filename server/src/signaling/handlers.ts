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


/** Sockets that aren't in a room: they get the open rooms list whenever it changes */
export const LOBBY = "lobby";

/** Sends the current open rooms list to one socket */
export function listRooms(state: RoomState, socket: Socket): void {
    socket.emit("listRooms", {roomsList: state.listedRooms()});
}

export async function handleJoin(state: RoomState, socket: Socket, data: unknown): Promise<void> {
    const join = parseJoin(data);
    const refuse = (message: string) => socket.emit("joinRefused", {message, joinId: join?.joinId});
    if (socket.data.joining || state.socketRooms.has(socket.id)) {
        refuse("You are already connected to a room");
        return;
    }
    if (!join) {
        refuse("Invalid join request");
        return;
    }
    if (!joinLimiter.tryTake(clientIp(socket))) {
        refuse("Too many join attempts, wait a moment");
        return;
    }

    const {name, password, pfpUrl} = join;
    const roomId = roomKey(join.roomId);
    socket.data.joining = true;
    socket.data.leaveRequested = false;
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
                    refuse("Invalid password");
                    return;
                }
            }
        }
        if (hash === null) {
            refuse("Server is busy, try again in a moment");
            return;
        }
        // state may have changed while hashing
        if (!socket.connected) return;
        if (socket.data.leaveRequested) {
            refuse("Join cancelled");
            return;
        }
        if (state.rooms.get(roomId) !== room) {
            refuse("Room was closed, try again");
            return;
        }
        if (room.members.size >= maxRoomSize()) {
            refuse(`Room is full (max ${maxRoomSize()} people)`);
            return;
        }

        room.members.set(socket.id, {username: name, pfpUrl});
        state.socketRooms.set(socket.id, roomId);
        await socket.leave(LOBBY);
        await socket.join(roomId);
        state.onRoomsChanged();

        socket.broadcast.to(roomId).emit("PeerJoined", {id: socket.id, username: name, pfpUrl});
        socket.emit("roomConnected", {selfID: socket.id, roomID: room.name, memberCount: room.members.size, joinId: join.joinId});
        await sendUserCredentials(socket, name);
    } catch (err) {
        console.error("join failed:", err);
        refuse("Join failed");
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
    if (roomId === undefined) {
        // the user cancelled a join that is still being processed
        if (socket.data.joining) socket.data.leaveRequested = true;
        return;
    }
    state.handleUserRoomDisconnected(socket);
    socket.leave(roomId);
    socket.join(LOBBY);
    listRooms(state, socket);
}
