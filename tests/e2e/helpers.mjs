// Shared helpers for the browser end-to-end tests.
// Requires built server and frontend (npm run build) and a Chrome/Chromium binary (CHROME_PATH).
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import path from "node:path";
import puppeteer from "puppeteer-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const PORT = Number(process.env.E2E_PORT || 3101);
export const BASE = `http://localhost:${PORT}`;
export const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Starts the built signaling server; resolves with a handle that can stop it */
export async function startServer(env = {}) {
    const proc = spawn(process.execPath, ["dist/index.js"], {
        cwd: path.join(root, "server"),
        env: {...process.env, PORT: String(PORT), ...env},
        stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise((resolve, reject) => {
        proc.on("exit", code => reject(new Error(`server exited with ${code}`)));
        proc.stdout.on("data", d => String(d).includes("server is running") && resolve());
    });
    return {
        stop: () => new Promise(r => {
            proc.removeAllListeners("exit");
            proc.on("exit", r);
            proc.kill();
        }),
    };
}

export function launchBrowser() {
    return puppeteer.launch({
        executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
        headless: true,
        args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required", "--no-sandbox"],
    });
}

/**
 * Opens the client page, initializes audio and joins the room given in params.
 * Every RTCPeerConnection the page creates is recorded in window.__pcs.
 */
export async function openPeer(browser, params, {instrument = null, join = true} = {}) {
    const page = await browser.newPage();
    page.on("pageerror", e => console.log(`[pageerror ${params.get?.("username") ?? ""}]`, e.message));
    await page.evaluateOnNewDocument(() => {
        window.__pcs = [];
        const Original = window.RTCPeerConnection;
        window.RTCPeerConnection = class extends Original {
            constructor(...args) {
                super(...args);
                window.__pcs.push(this);
            }
        };
    });
    if (instrument) await page.evaluateOnNewDocument(instrument);
    await page.goto(`${BASE}/?${new URLSearchParams(params)}`);
    if (join) {
        await page.click("#initButton");
        await page.waitForSelector("#joinRoomButton", {visible: true});
        await page.click("#joinRoomButton");
    }
    return page;
}

/** ICE states of the page's peer connections that are not closed */
export const livePcs = page => page.evaluate(() => window.__pcs.filter(p => p.signalingState !== "closed").map(p => p.iceConnectionState));

/** Waits until the page has exactly `count` live, connected peer connections */
export async function waitConnected(page, count = 1, ms = 20000) {
    const end = Date.now() + ms;
    let states = [];
    while (Date.now() < end) {
        states = await livePcs(page);
        if (states.length === count && states.every(s => s === "connected" || s === "completed")) return states;
        await sleep(250);
    }
    throw new Error(`peer connections not connected: ${JSON.stringify(states)}`);
}
