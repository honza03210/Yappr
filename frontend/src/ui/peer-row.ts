import * as jdenticon from "jdenticon";
import {getUrlParam} from "../configs/url-params";

/** Distance unit of the game's coordinates; integrations whose units aren't metres pass distance_unit (empty hides it) */
const DISTANCE_UNIT = getUrlParam("distance_unit") ?? "m";
const SPOKEN_UNIT = DISTANCE_UNIT === "m" ? "metres" : DISTANCE_UNIT;

export type ConnectionState = "connecting" | "live" | "reconnecting" | "failed";

const CONNECTION_TEXT: Record<ConnectionState, string> = {
    connecting: "Connecting…",
    live: "",
    reconnecting: "Connection dropped, reconnecting…",
    failed: "Can't connect to them. Still trying; if it lasts, one of you should rejoin.",
};

/**
 * One person on the channel: avatar, name, on-air tag, signal bars for how close they are in the game,
 * distance and a button muting them for you.
 */
export class PeerRow {
    readonly root: HTMLLIElement;
    readonly audio: HTMLAudioElement;
    readonly muteButton: HTMLButtonElement;
    private readonly stateText: HTMLSpanElement;
    private readonly distText: HTMLSpanElement;
    private connection: ConnectionState = "connecting";
    private positionText = "";
    /** the browser blocks all sound until the user clicks the page */
    private soundOff = false;
    /** distance in game units, Infinity when unknown; used to sort the list */
    distance = Infinity;

    constructor(readonly id: string, readonly username: string, pfpUrl: string) {
        const li = document.createElement("li");
        li.className = "peer";
        li.id = "peerContainer-" + id;
        li.dataset.conn = "connecting";
        li.dataset.bars = "0";

        const avatar = document.createElement("span");
        avatar.className = "avatar";
        avatar.append(createAvatar(username, pfpUrl));

        const who = document.createElement("div");
        who.className = "who";
        const line = document.createElement("div");
        line.className = "who-line";
        const name = document.createElement("span");
        name.className = "peer-name";
        name.dir = "auto";
        name.textContent = username;
        const tag = document.createElement("span");
        tag.className = "on-air-tag";
        tag.textContent = "ON AIR";
        tag.setAttribute("aria-hidden", "true");
        line.append(name, tag);
        this.stateText = document.createElement("span");
        this.stateText.className = "peer-state";
        who.append(line, this.stateText);

        const bars = document.createElement("span");
        bars.className = "bars";
        bars.setAttribute("aria-hidden", "true");
        bars.innerHTML = "<i></i><i></i><i></i><i></i><i></i>";

        this.distText = document.createElement("span");
        this.distText.className = "dist";

        this.muteButton = document.createElement("button");
        this.muteButton.type = "button";
        this.muteButton.className = "peer-mute";
        this.muteButton.setAttribute("aria-pressed", "false");
        // a toggle: the name stays the same, aria-pressed carries the state
        this.muteButton.setAttribute("aria-label", `Mute ${username} for you`);
        this.muteButton.title = "Mute for you only";
        this.muteButton.innerHTML =
            `<svg class="icon on" aria-hidden="true"><use href="#i-speaker"/></svg>`
            + `<svg class="icon off" aria-hidden="true"><use href="#i-speaker-off"/></svg>`;

        this.audio = document.createElement("audio");
        this.audio.id = "remoteAudio-" + id;
        this.audio.autoplay = true;
        this.audio.hidden = true;

        li.append(avatar, who, bars, this.distText, this.muteButton, this.audio);
        this.root = li;
        this.render();
    }

    setConnection(state: ConnectionState) {
        if (state === this.connection) return;
        this.connection = state;
        this.root.dataset.conn = state;
        this.render();
    }

    setSpeaking(speaking: boolean) {
        const value = String(speaking);
        if (this.root.dataset.speaking === value) return;
        this.root.dataset.speaking = value;
        this.render();
    }

    setMuted(muted: boolean) {
        this.root.dataset.muted = String(muted);
        this.muteButton.setAttribute("aria-pressed", String(muted));
        this.muteButton.title = muted ? "Unmute for you" : "Mute for you only";
        this.render();
    }

    /** While the browser blocks sound, nothing on the row may claim you can hear them */
    setSoundOff(off: boolean) {
        if (off === this.soundOff) return;
        this.soundOff = off;
        this.root.dataset.sound = off ? "off" : "on";
        this.render();
    }

    /**
     * @param distance distance in game units, or null when either side has no game position
     * @param loudness 0..1, how loud they are at that distance
     */
    setProximity(distance: number | null, loudness: number) {
        const bars = distance === null ? 5 : Math.ceil(loudness * 5);
        if (this.root.dataset.bars !== String(bars)) this.root.dataset.bars = String(bars);
        this.distance = distance ?? Infinity;
        const text = distance === null ? "" : `${Math.round(distance)}`;
        if (this.distText.dataset.value !== text) {
            this.distText.dataset.value = text;
            this.distText.textContent = text;
            if (text && DISTANCE_UNIT) {
                const unit = document.createElement("small");
                unit.textContent = DISTANCE_UNIT;
                this.distText.append(unit);
            }
        }
        const positionText = distance === null
            ? "Full volume"
            : bars === 0 ? "Out of earshot" : "";
        if (positionText !== this.positionText) {
            this.positionText = positionText;
            this.render();
        }
    }

    private render() {
        const muted = this.root.dataset.muted === "true";
        const text = CONNECTION_TEXT[this.connection]
            || (this.soundOff ? "Sound off: click the page to hear" : "")
            || (muted ? "Muted for you" : this.positionText);
        if (this.stateText.textContent !== text) this.stateText.textContent = text;
        const where = this.distance === Infinity ? "" : `, ${Math.round(this.distance)} ${SPOKEN_UNIT} away`;
        // part of the row's name, read when someone moves to it (not a live region: it would never stop talking)
        const speaking = this.root.dataset.speaking === "true" ? ", speaking" : "";
        this.root.setAttribute("aria-label", `${this.username}${speaking}${where}${text ? ". " + text : ""}`);
    }
}

export function createAvatar(username: string, pfpUrl: string): HTMLImageElement | SVGSVGElement {
    if (pfpUrl) {
        const img = document.createElement("img");
        img.src = pfpUrl;
        img.alt = "";
        img.referrerPolicy = "no-referrer";
        return img;
    }
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", "48");
    svg.setAttribute("height", "48");
    jdenticon.update(svg, username || "?");
    return svg;
}
