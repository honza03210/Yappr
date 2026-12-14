import {test} from "node:test";
import assert from "node:assert/strict";
import {parseCandidate, parseDest, parseJoin, parseSessionDescription} from "./validation.js";
import {ConcurrencyLimiter, TokenBucket} from "./rate-limit.js";
import {getIceServers, resetIceServerCache} from "./credentials.js";
import {isOriginAllowed} from "../allowed-origins.js";

test("parseJoin accepts a valid join and defaults optional fields", () => {
    assert.deepEqual(parseJoin({roomId: "r", name: "n", password: "p"}), {roomId: "r", name: "n", password: "p", pfpUrl: "", joinId: undefined});
    assert.equal(parseJoin({roomId: "r", name: "n"})?.password, "");
    assert.equal(parseJoin({roomId: "r", name: "n", joinId: 4})?.joinId, 4);
    for (const joinId of [-1, 1.5, "4", {}, 2 ** 60]) assert.equal(parseJoin({roomId: "r", name: "n", joinId})?.joinId, undefined);
});

test("parseJoin rejects malformed payloads", () => {
    for (const bad of [null, "x", 1, [], {roomId: "r"}, {roomId: {}, name: "n"}, {roomId: "", name: "n"},
        {roomId: "r", name: "n", password: 5}, {roomId: "x".repeat(65), name: "n"}, {roomId: "r", name: "x".repeat(33)}]) {
        assert.equal(parseJoin(bad), null, JSON.stringify(bad));
    }
});

test("parseJoin drops non-http profile picture urls", () => {
    assert.equal(parseJoin({roomId: "r", name: "n", pfpUrl: "javascript:alert(1)"})?.pfpUrl, "");
    assert.equal(parseJoin({roomId: "r", name: "n", pfpUrl: "https://a.b/c.png"})?.pfpUrl, "https://a.b/c.png");
});

test("session description, candidate and dest validation", () => {
    assert.deepEqual(parseSessionDescription({type: "offer", sdp: "v=0"}, "offer"), {type: "offer", sdp: "v=0"});
    assert.equal(parseSessionDescription({type: "answer", sdp: "v=0"}, "offer"), null);
    assert.equal(parseSessionDescription({type: "offer", sdp: "x".repeat(20_001)}, "offer"), null);
    assert.equal(parseCandidate({candidate: "c", sdpMid: "0", sdpMLineIndex: 0})?.candidate, "c");
    assert.equal(parseCandidate({candidate: "c", sdpMLineIndex: -1}), null);
    assert.equal(parseCandidate("c"), null);
    assert.equal(parseDest({dest: "abc"}), "abc");
    assert.equal(parseDest({dest: 1}), null);
});

test("TokenBucket allows a burst, then throttles", () => {
    const bucket = new TokenBucket(3, 0.001);
    assert.deepEqual([1, 2, 3, 4].map(() => bucket.tryTake()), [true, true, true, false]);
});

test("ConcurrencyLimiter never exceeds its limit and rejects when the queue is full", async () => {
    const limiter = new ConcurrencyLimiter(2, 2);
    let running = 0, maxRunning = 0;
    const task = async () => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        await new Promise(r => setTimeout(r, 20));
        running--;
        return "done";
    };
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => limiter.run(task)));
    assert.equal(maxRunning, 2);
    assert.deepEqual(results, ["done", "done", "done", "done", null]);
});

test("origin check", () => {
    assert.equal(isOriginAllowed(undefined, "x"), true);
    assert.equal(isOriginAllowed("http://localhost:5173", "other"), true);
    assert.equal(isOriginAllowed("https://my.host", "my.host"), true);
    assert.equal(isOriginAllowed("https://evil.example", "my.host"), false);
    assert.equal(isOriginAllowed("not a url", "my.host"), false);
});

test("TURN credentials: static fallback, Cloudflare caching, failure backoff", async (t) => {
    const realFetch = globalThis.fetch;
    t.after(() => {
        globalThis.fetch = realFetch;
        delete process.env.CLOUDFLARE_TURN_KEY_ID;
        delete process.env.CLOUDFLARE_TURN_KEY_API_TOKEN;
    });
    let calls = 0;
    let fail = false;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
        calls++;
        if (fail) return {ok: false, status: 500} as Response;
        assert.match(url, /\/turn\/keys\/kid\/credentials\/generate-ice-servers$/);
        assert.equal((init.headers as Record<string, string>).Authorization, "Bearer tok");
        return {ok: true, status: 201, json: async () => ({iceServers: [{urls: "turn:t", username: "u", credential: "c"}]})} as Response;
    }) as typeof fetch;

    resetIceServerCache();
    const fallback = await getIceServers();
    assert.equal(calls, 0);
    assert.ok(JSON.stringify(fallback).includes("stun:"));

    process.env.CLOUDFLARE_TURN_KEY_ID = "kid";
    process.env.CLOUDFLARE_TURN_KEY_API_TOKEN = "tok";
    resetIceServerCache();
    const results = await Promise.all([getIceServers(), getIceServers(), getIceServers()]);
    await getIceServers();
    assert.equal(calls, 1, "concurrent and later calls share one request");
    assert.equal(results[0][0]!.username, "u");

    fail = true;
    calls = 0;
    resetIceServerCache();
    const afterFailure = await getIceServers();
    await getIceServers();
    assert.equal(calls, 1, "no retry storm after a failure");
    assert.ok(JSON.stringify(afterFailure).includes("stun:"));
});
