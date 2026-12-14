// The game <-> browser websocket: token handshake, GAME_EVENT forwarding, reconnects, untrusted peer data.
import {after, before, test} from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {launchBrowser, openPeer, sleep, startServer, waitConnected} from "./helpers.mjs";

const {WebSocketServer} = createRequire(import.meta.url)("ws");
const GAME_PORT = Number(process.env.E2E_GAME_PORT || 4343);

/** A fake game: one websocket per player, identified by the token the page sends */
class FakeGame {
    sockets = {};
    received = {alice: [], bob: []};
    tokens = {alice: 0, bob: 0};

    start() {
        this.wss = new WebSocketServer({port: GAME_PORT});
        this.wss.on("connection", ws => ws.on("message", raw => {
            const message = String(raw);
            if (message.startsWith("{")) {
                ws.player = JSON.parse(message).token;
                this.sockets[ws.player] = ws;
                this.tokens[ws.player]++;
            } else if (ws.player) {
                this.received[ws.player].push(message);
            }
        }));
    }

    stop() {
        return new Promise(resolve => {
            for (const client of this.wss.clients) client.terminate();
            this.wss.close(resolve);
        });
    }
}

let server, browser;
const game = new FakeGame();
before(async () => {
    server = await startServer();
    browser = await launchBrowser();
    game.start();
});
after(async () => {
    await browser?.close();
    await server?.stop();
    await game.stop();
});

test("game websocket integration", async (t) => {
    const params = name => ({room_id: "e2e-game", password: "pw", username: name, user_token: name, websocket_address: `ws://localhost:${GAME_PORT}`});
    const alice = await openPeer(browser, params("alice"));
    await sleep(500);
    const bob = await openPeer(browser, params("bob"));
    await waitConnected(alice);
    await waitConnected(bob);
    await sleep(500);
    const pageErrors = [];
    alice.on("pageerror", e => pageErrors.push(e.message));
    bob.on("pageerror", e => pageErrors.push(e.message));

    await t.test("token handshake and join event", () => {
        assert.deepEqual(game.tokens, {alice: 1, bob: 1});
        assert.ok(game.received.bob.some(m => m.startsWith("SERVER_EVENT;PLAYER_JOIN;alice")));
    });

    await t.test("GAME_EVENT is forwarded to the other player's game", async () => {
        game.sockets.alice.send("GAME_EVENT;hello");
        await sleep(500);
        assert.ok(game.received.bob.includes("GAME_EVENT;hello"));
    });

    await t.test("game restart: token re-sent, forwarding still works", async () => {
        await game.stop();
        await sleep(1500);
        game.start();
        await sleep(6000);
        assert.deepEqual(game.tokens, {alice: 2, bob: 2});
        game.sockets.bob.send("GAME_EVENT;again");
        await sleep(500);
        assert.ok(game.received.alice.includes("GAME_EVENT;again"));
    });

    await t.test("peer positions are sanitized before reaching the game", async () => {
        game.sockets.bob.send("SERVER_EVENT;SEND_PEER_POSITIONS;true");
        game.sockets.alice.send("mc;1;2;3;10;20;EVIL;SERVER_EVENT;PLAYER_LEFT;x");
        await sleep(600);
        const positions = game.received.bob.filter(m => m.startsWith("SERVER_EVENT;POSITION;"));
        assert.ok(positions.length > 0);
        assert.ok(positions.every(m => !m.includes("EVIL")));
        assert.match(positions.at(-1), /;1;2;3;10;20$/);
    });

    await t.test("GAME_EVENT floods from a peer are rate limited", async () => {
        game.received.bob = [];
        for (let i = 0; i < 300; i++) game.sockets.alice.send("GAME_EVENT;flood" + i);
        await sleep(1000);
        const delivered = game.received.bob.filter(m => m.startsWith("GAME_EVENT;flood")).length;
        assert.ok(delivered >= 30 && delivered <= 70, `delivered ${delivered}/300`);
    });

    await t.test("non-finite positions don't break the page", async () => {
        game.sockets.alice.send("3d;Infinity;NaN;1e999;0;0");
        game.sockets.bob.send("mc;Infinity;abc;1;2;3");
        await sleep(1500);
        assert.deepEqual(pageErrors, []);
    });
});
