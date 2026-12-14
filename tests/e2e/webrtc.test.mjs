// Two real Chrome peers with fake microphones: connection, ICE restart, signaling reconnect, cleanup, audio.
import {after, before, test} from "node:test";
import assert from "node:assert/strict";
import {BASE, launchBrowser, livePcs, openPeer, sleep, startServer, waitConnected} from "./helpers.mjs";

let server, browser;
before(async () => {
    server = await startServer();
    browser = await launchBrowser();
});
after(async () => {
    await browser?.close();
    await server?.stop();
});

const room = name => ({room_id: "e2e-" + name, password: "pw", websocket_address: "ws://localhost:1"});

test("peers connect, recover with an ICE restart and rejoin after a server restart", async () => {
    const alice = await openPeer(browser, {...room("conn"), username: "alice"});
    await sleep(500);
    const bob = await openPeer(browser, {...room("conn"), username: "bob"});
    await waitConnected(alice);
    await waitConnected(bob);

    // ICE restart: pretend the offerer's connection failed (existing members offer to newcomers -> alice)
    const ufrag = page => page.evaluate(() =>
        window.__pcs.find(p => p.signalingState !== "closed").localDescription.sdp.match(/a=ice-ufrag:(\S+)/)[1]);
    const before = [await ufrag(alice), await ufrag(bob)];
    await alice.evaluate(() => {
        const pc = window.__pcs.find(p => p.signalingState !== "closed");
        Object.defineProperty(pc, "iceConnectionState", {get: () => "failed", configurable: true});
        pc.dispatchEvent(new Event("iceconnectionstatechange"));
        setTimeout(() => delete pc.iceConnectionState, 1500);
    });
    await sleep(3000);
    const afterRestart = [await ufrag(alice), await ufrag(bob)];
    assert.notEqual(afterRestart[0], before[0], "offerer renegotiated ICE");
    assert.notEqual(afterRestart[1], before[1], "answerer renegotiated ICE");
    await waitConnected(alice);
    await waitConnected(bob);

    // signaling server restart: both rejoin, exactly one live connection each
    await server.stop();
    await sleep(1500);
    assert.match(await alice.$eval("#statusLine", e => e.innerText), /reconnecting/);
    assert.match(await alice.title(), /^Reconnecting/);
    server = await startServer();
    await waitConnected(alice, 1, 30000);
    await waitConnected(bob, 1, 30000);
    assert.equal(await alice.$$eval("[id^=peerContainer-]", els => els.length), 1, "one peer tile");
    await alice.close();
    await bob.close();
});

test("leaving peers don't leave timers or draw loops behind", async () => {
    const instrument = () => {
        const live = new Set();
        window.__live = live;
        window.__raf = 0;
        const si = window.setInterval.bind(window), ci = window.clearInterval.bind(window), raf = window.requestAnimationFrame.bind(window);
        window.setInterval = (...a) => {
            const id = si(...a);
            live.add(id);
            return id;
        };
        window.clearInterval = id => {
            live.delete(id);
            ci(id);
        };
        window.requestAnimationFrame = cb => raf(t => {
            window.__raf++;
            cb(t);
        });
    };
    const alice = await openPeer(browser, {...room("leak"), username: "alice"}, {instrument});
    const metrics = async () => {
        await alice.bringToFront();
        await sleep(300);
        const r0 = await alice.evaluate(() => window.__raf);
        await sleep(1000);
        return alice.evaluate(r0 => ({intervals: window.__live.size, rafPerSec: window.__raf - r0}), r0);
    };
    await sleep(1500);
    const baseline = await metrics();
    for (let i = 0; i < 3; i++) {
        const bob = await openPeer(browser, {...room("leak"), username: "bob" + i});
        await alice.waitForSelector("[id^=peerContainer-]", {timeout: 15000});
        await sleep(2000);
        if (i === 0) {
            const during = await metrics();
            assert.ok(during.intervals > baseline.intervals && during.rafPerSec > baseline.rafPerSec * 1.5, `peer adds work: ${JSON.stringify(during)}`);
        }
        await bob.close();
        await alice.waitForFunction(() => !document.querySelector("[id^=peerContainer-]"), {timeout: 70000});
    }
    await sleep(500);
    const end = await metrics();
    assert.equal(end.intervals, baseline.intervals, "timers back to baseline");
    assert.ok(end.rafPerSec <= baseline.rafPerSec * 1.5 + 5, `draw loops back to baseline: ${JSON.stringify({baseline, end})}`);
    await alice.close();
});

test("voice processing on by default, can be turned off; mute toggles the microphone", async () => {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => {
        const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async c => {
            const s = await gum(c);
            window.__stream = s;
            return s;
        };
    });
    for (const processing of [true, false]) {
        await page.goto(`${BASE}/?${new URLSearchParams({...room("vp" + processing), username: "v"})}`);
        if (!processing) await page.click("#voiceProcessing");
        await page.click("#joinRoomButton");
        await page.waitForSelector("#muteButton", {visible: true});
        assert.equal(await page.evaluate(() => window.__stream.getAudioTracks()[0].getSettings().echoCancellation), processing);
    }
    const state = () => page.evaluate(() => [window.__stream.getAudioTracks()[0].enabled, document.querySelector("#muteButton").getAttribute("aria-pressed")]);
    await page.click("#muteButton");
    assert.deepEqual(await state(), [false, "true"]);
    assert.match(await page.title(), /^Muted/);
    // the M key toggles too, but not while typing
    await page.keyboard.press("m");
    assert.deepEqual(await state(), [true, "false"]);
    assert.match(await page.title(), /^On air/);

    // switching echo cancellation mid-call swaps in a new microphone track
    await page.click("#voiceProcessingLive");
    await page.waitForFunction(() => window.__stream.getAudioTracks()[0].getSettings().echoCancellation === true, {timeout: 5000});

    // leaving stays on the page, releases the microphone and can rejoin
    await page.click("#leaveRoomButton");
    await page.waitForSelector("#rejoinButton", {visible: true});
    assert.equal(await page.evaluate(() => window.__stream.getAudioTracks()[0].readyState), "ended");
    await page.click("#rejoinButton");
    await page.waitForSelector("#muteButton", {visible: true});
    assert.equal(await page.evaluate(() => window.__stream.getAudioTracks()[0].readyState), "live");
    await page.close();
});

test("URL fragment parameters are used and never sent over the network", async () => {
    const page = await browser.newPage();
    const sent = [];
    const cdp = await page.createCDPSession();
    await cdp.send("Network.enable");
    cdp.on("Network.requestWillBeSent", e => sent.push(e.request.url + JSON.stringify(e.request.headers)));
    await page.goto(`${BASE}/?username=q&room_id=r#password=s3cret&username=frag`);
    await sleep(500);
    assert.deepEqual(await page.evaluate(() => ["name", "roomID", "password"].map(id => document.getElementById(id).value)), ["frag", "r", "s3cret"]);
    assert.ok(sent.length > 2 && !sent.some(s => s.includes("s3cret")));
    await page.close();
});

test("autojoin joins without clicks; statistics button only with ?stats", async () => {
    const alice = await openPeer(browser, {...room("auto"), username: "alice"});
    await sleep(500);
    const bob = await openPeer(browser, {...room("auto"), username: "bob", autojoin: "true", stats: ""}, {join: false});
    await waitConnected(alice);
    await waitConnected(bob);
    assert.equal(await bob.$eval("#downloadStatsButton", e => getComputedStyle(e).display), "block");
    assert.equal(await alice.$eval("#downloadStatsButton", e => getComputedStyle(e).display), "none");
    await alice.close();
    await bob.close();
});

test("autojoin without a user gesture asks for a click to enable sound", async () => {
    // headless Chrome never suspends audio, so simulate a browser that blocks audio until a user gesture
    const instrument = () => {
        const Original = window.AudioContext;
        window.AudioContext = class extends Original {
            #resumed = false;
            get state() {
                return this.#resumed ? super.state : "suspended";
            }
            async resume() {
                this.#resumed = true;
                window.__resumed = true;
                return super.resume();
            }
        };
    };
    const page = await openPeer(browser, {...room("gesture"), username: "solo", autojoin: "1"}, {join: false, instrument});
    await page.waitForFunction(() => document.getElementById("statusLine").innerText.includes("Click anywhere"), {timeout: 10000});
    assert.match(await page.title(), /^Click to hear/);
    await page.click("body");
    await page.waitForFunction(() => window.__resumed && !document.getElementById("statusLine").innerText.includes("Click anywhere"), {timeout: 5000});
    await page.close();
});

test("retrying after a wrong password sends a single join", async () => {
    const alice = await openPeer(browser, {...room("retry"), username: "alice"});
    await sleep(500);
    const bob = await openPeer(browser, {...room("retry"), username: "bob", password: "wrong"});
    const errors = [];
    bob.on("console", m => ["error", "warn"].includes(m.type()) && errors.push(m.text()));
    await bob.waitForFunction(() => /password/i.test(document.getElementById("errorMsg").innerText), {timeout: 10000});
    assert.equal(await bob.$eval("#password", e => e.getAttribute("aria-invalid")), "true");
    // a refused join is visible from a background tab and nothing still claims "Joining…"
    assert.match(await bob.title(), /^Can't join e2e-retry/);
    const strip = await bob.$eval("#statusLine", e => e.innerText);
    assert.match(strip, /Couldn't join/);
    assert.doesNotMatch(strip, /Joining/);
    assert.equal(await bob.$eval("#channelName", e => e.textContent), "e2e-retry");
    // the error sits under the password field and is part of its description
    assert.ok(await bob.$eval("#errorMsg", e => !!e.previousElementSibling?.querySelector("#password")));
    assert.match(await bob.$eval("#password", e => e.getAttribute("aria-describedby")), /errorMsg/);
    // fixing the field clears its error
    await bob.$eval("#password", e => e.value = "");
    await bob.bringToFront();
    await bob.type("#password", "pw");
    assert.equal(await bob.$eval("#password", e => e.getAttribute("aria-invalid")), null);
    assert.equal(await bob.$eval("#errorMsg", e => e.textContent), "");
    await bob.click("#joinRoomButton");
    await waitConnected(bob);
    await sleep(1500);
    // a duplicate join would be answered with "You are already connected to a room"
    assert.ok(!errors.some(e => e.includes("already connected")), errors.join("\n"));
    assert.equal(await bob.$eval("#joinRoomButton", e => e.offsetParent), null, "join form hidden in the room");
    await alice.close();
    await bob.close();
});

test("room names ignore case; the room keeps its first spelling", async () => {
    const alice = await openPeer(browser, {...room("Case"), password: "", username: "alice"});
    await sleep(500);
    const bob = await openPeer(browser, {...room("case"), room_id: "E2E-CASE", password: "", username: "bob"});
    await waitConnected(bob);
    await bob.waitForFunction(() => document.getElementById("channelName").textContent === "e2e-Case", {timeout: 5000});
    await alice.close();
    await bob.close();
});

test("a join can be cancelled while waiting for the microphone", async () => {
    // a microphone prompt nobody answers
    const page = await openPeer(browser, {...room("cancel"), username: "carol"}, {
        join: false,
        instrument: () => {
            navigator.mediaDevices.getUserMedia = () => new Promise(() => {});
        },
    });
    await page.bringToFront();
    await page.click("#joinRoomButton");
    await page.waitForFunction(() => document.body.dataset.state === "joining");
    await page.click("#cancelJoinButton");
    await page.waitForFunction(() => document.body.dataset.state === "idle");
    assert.equal(await page.title(), "Yappr");
    assert.equal(await page.$eval("#joinRoomButton", e => e.disabled), false);
    await page.close();
});
