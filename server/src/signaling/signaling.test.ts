import {after, before, test} from "node:test";
import assert from "node:assert/strict";
import {createServer, type Server as HttpServer} from "http";
import type {AddressInfo} from "net";
import {io, type Socket} from "socket.io-client";
import {signaling} from "./index.js";

// Integration tests of the signaling server over real socket.io connections.
// Runs in its own process (node --test isolates files), so the module-level rate limiters start fresh.

process.env.MAX_ROOM_SIZE = "3";

let httpServer: HttpServer;
let url: string;
const sockets: Socket[] = [];

before(async () => {
    httpServer = createServer();
    signaling(httpServer);
    await new Promise<void>(resolve => httpServer.listen(0, resolve));
    url = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
});

after(async () => {
    sockets.forEach(s => s.close());
    await new Promise(resolve => httpServer.close(resolve));
});

let ipCounter = 0;

/**
 * Connects a client. Each one gets its own client IP (the server trusts X-Forwarded-For from localhost),
 * so the per-IP rate limits of one test don't affect the others.
 */
function connect(ip = `10.0.0.${++ipCounter}`): Promise<Socket> {
    return new Promise((resolve, reject) => {
        const socket = io(url, {transports: ["websocket"], forceNew: true, reconnection: false, extraHeaders: {"x-forwarded-for": ip}});
        sockets.push(socket);
        socket.on("connect", () => resolve(socket));
        socket.on("connect_error", reject);
    });
}

function next<T = any>(socket: Socket, event: string, ms = 3000): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
        socket.once(event, (data: T) => {
            clearTimeout(timer);
            resolve(data);
        });
    });
}

/** Joins and resolves "ok" or the error message */
function join(socket: Socket, payload: unknown): Promise<string> {
    const result = Promise.race([
        next(socket, "roomConnected").then(() => "ok"),
        next<{ message: string }>(socket, "joinRefused").then(e => e.message),
    ]);
    socket.emit("join", payload);
    return result;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

test("malformed joins are rejected without crashing the server", async () => {
    const evil = await connect();
    for (const payload of [{roomId: "x"}, {roomId: "__proto__", name: "a", password: "a"}, {roomId: "constructor", name: "a"}, null, "str"]) {
        evil.emit("join", payload);
    }
    await sleep(300);
    const fresh = await connect();
    assert.equal(await join(fresh, {roomId: "x"}), "Invalid join request");
});

test("join, password check, offer/candidate relay, leave", async () => {
    const [a, b, c] = await Promise.all([connect(), connect(), connect()]);
    assert.equal(await join(a, {roomId: "room1", name: "alice", password: "pw"}), "ok");

    const peerJoined = next(a, "PeerJoined");
    assert.equal(await join(b, {roomId: "room1", name: "bob", password: "pw", pfpUrl: "javascript:x"}), "ok");
    const joined = await peerJoined;
    assert.equal(joined.username, "bob");
    assert.equal(joined.pfpUrl, "");

    assert.equal(await join(c, {roomId: "room1", name: "eve", password: "wrong"}), "Invalid password");

    const offer = next(b, "getOffer");
    a.emit("offer", {dest: b.id, sdp: {type: "offer", sdp: "v=0"}});
    const received = await offer;
    assert.equal(received.id, a.id);
    assert.equal(received.username, "alice");
    assert.equal(received.sdp.sdp, "v=0");

    const candidate = next(a, "getCandidate");
    b.emit("candidate", {dest: a.id, candidate: {candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0}});
    assert.equal((await candidate).candidate.candidate.candidate, "candidate:1");

    let leaked = false;
    c.once("getOffer", () => leaked = true);
    a.emit("offer", {dest: c.id, sdp: {type: "offer", sdp: "x"}});
    await sleep(200);
    assert.equal(leaked, false, "no relay to a socket outside the room");

    const left = next(a, "userDisconnected");
    b.disconnect();
    assert.equal((await left).id !== undefined, true);
});

test("concurrent creators of a room: exactly one wins", async () => {
    const [r1, r2] = await Promise.all([connect(), connect()]);
    const outcomes = await Promise.all([
        join(r1, {roomId: "race", name: "r1", password: "one"}),
        join(r2, {roomId: "race", name: "r2", password: "two"}),
    ]);
    assert.deepEqual(outcomes.sort(), ["Invalid password", "ok"]);
});

test("room list shows only rooms without a password", async () => {
    const [open, watcher] = await Promise.all([connect(), connect()]);
    assert.equal(await join(open, {roomId: "open-room", name: "o", password: ""}), "ok");
    const list = next(watcher, "listRooms");
    watcher.emit("listRooms");
    const ids = (await list).roomsList.map((r: { roomID: string }) => r.roomID);
    assert.ok(ids.includes("open-room"));
    assert.ok(!ids.includes("room1"));
});

test("room names ignore case and keep the first spelling", async () => {
    const [first, second, watcher] = await Promise.all([connect(), connect(), connect()]);
    assert.equal(await join(first, {roomId: "Castle", name: "a", password: ""}), "ok");
    const joined = next(second, "roomConnected");
    const peerJoined = next(first, "PeerJoined");
    second.emit("join", {roomId: "CASTLE", name: "b", password: ""});
    const confirmation = await joined;
    assert.equal(confirmation.roomID, "Castle");
    assert.equal(confirmation.memberCount, 2);
    assert.equal((await peerJoined).username, "b");
    const list = next(watcher, "listRooms");
    watcher.emit("listRooms");
    const castles = (await list).roomsList.filter((r: { roomID: string }) => r.roomID.toLowerCase() === "castle");
    assert.deepEqual(castles, [{roomID: "Castle", numberOfUsers: 2}]);
});

test("sockets outside rooms get the open rooms list when it changes, members don't", async () => {
    const [lobby, member, opener] = await Promise.all([connect(), connect(), connect()]);
    assert.equal(await join(member, {roomId: "busy-room", name: "m", password: ""}), "ok");
    let memberUpdates = 0;
    member.on("listRooms", () => memberUpdates++);
    const pushed = new Promise<{ roomID: string, numberOfUsers: number }[]>(resolve => {
        lobby.on("listRooms", ({roomsList}) => {
            if (roomsList.some((r: { roomID: string }) => r.roomID === "pushed-room")) resolve(roomsList);
        });
    });
    assert.equal(await join(opener, {roomId: "pushed-room", name: "p", password: ""}), "ok");
    const list = await pushed;
    assert.deepEqual(list.find(r => r.roomID === "pushed-room"), {roomID: "pushed-room", numberOfUsers: 1});
    await new Promise(r => setTimeout(r, 400));
    assert.equal(memberUpdates, 0);
});

test("replies echo the join id; roomLeave cancels a join still being processed", async () => {
    const [a, b, c] = await Promise.all([connect(), connect(), connect()]);
    const confirmed = next(a, "roomConnected");
    a.emit("join", {roomId: "ids", name: "a", password: "pw", joinId: 7});
    assert.equal((await confirmed).joinId, 7);

    const refused = next(b, "joinRefused");
    b.emit("join", {roomId: "ids", name: "b", password: "nope", joinId: 3});
    assert.deepEqual(await refused, {message: "Invalid password", joinId: 3});

    // the password hash takes a moment: the leave arrives while the join is in progress
    const cancelled = next(c, "joinRefused");
    c.emit("join", {roomId: "ids", name: "c", password: "pw", joinId: 9});
    c.emit("roomLeave");
    assert.deepEqual(await cancelled, {message: "Join cancelled", joinId: 9});
    // and the socket can join again right away
    const again = next(c, "roomConnected");
    c.emit("join", {roomId: "ids", name: "c", password: "pw", joinId: 10});
    const reply = await again;
    assert.equal(reply.joinId, 10);
    assert.equal(reply.memberCount, 2);
});

test("rooms are capped at MAX_ROOM_SIZE", async () => {
    const members = await Promise.all([1, 2, 3, 4].map(() => connect()));
    const results = [];
    for (const [i, s] of members.entries()) results.push(await join(s, {roomId: "big", name: "u" + i, password: ""}));
    assert.deepEqual(results, ["ok", "ok", "ok", "Room is full (max 3 people)"]);
});

test("a flooding socket gets disconnected", async () => {
    const flood = await connect();
    const disconnected = next(flood, "disconnect", 5000);
    for (let i = 0; i < 1000; i++) flood.emit("listRooms");
    await disconnected;
});

test("join attempts are rate limited per IP", async () => {
    const bf = await connect("10.9.9.9");
    let attempts = 0;
    let limited = false;
    for (let i = 0; i < 15 && !limited; i++) {
        attempts++;
        limited = (await join(bf, {roomId: "room1", name: "bf", password: "guess" + i})).startsWith("Too many join");
    }
    assert.ok(limited);
    assert.equal(attempts, 11, "burst of 10 attempts, the 11th is limited");
    // another IP is unaffected
    assert.equal(await join(await connect("10.9.9.10"), {roomId: "room1", name: "x", password: "wrong"}), "Invalid password");
});
