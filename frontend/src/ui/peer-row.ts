import * as jdenticon from "jdenticon";

export type ConnectionState = "connecting" | "live" | "reconnecting" | "failed";

const CONNECTION_TEXT: Record<ConnectionState, string> = {
    connecting: "Connecting…",
    live: "",
    reconnecting: "Connection dropped, reconnecting…",
    failed: "Can't reach them. Still trying…",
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
    /** distance in game units, Infinity when unknown; used to sort the list */
    distance = Infinity;

    constructor(readonly id: string, readonly username: string, pfpUrl: string) {
        const li = document.createElement("li");
        li.className = "peer roomBound";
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
        this.muteButton.setAttribute("aria-label", `Mute ${username} for you`);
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
        if (this.root.dataset.speaking !== value) this.root.dataset.speaking = value;
    }

    setMuted(muted: boolean) {
        this.root.dataset.muted = String(muted);
        this.muteButton.setAttribute("aria-pressed", String(muted));
        this.muteButton.setAttribute("aria-label", `${muted ? "Unmute" : "Mute"} ${this.username} for you`);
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
            this.distText.innerHTML = distance === null ? "" : `${text}<small>m</small>`;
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
            || (muted ? "Muted for you" : this.positionText);
        if (this.stateText.textContent !== text) this.stateText.textContent = text;
        const where = this.distance === Infinity ? "" : `, ${Math.round(this.distance)} metres away`;
        this.root.setAttribute("aria-label", `${this.username}${where}${text ? ". " + text : ""}`);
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
