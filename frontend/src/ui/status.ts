/**
 * The status strip under the room band shows one message at a time: the most important one.
 * The page usually sits in a background tab, so the tab title and favicon repeat the essentials.
 */

export type Tone = "info" | "attention" | "problem";

interface Message {
    text: string;
    tone: Tone;
    priority: number;
    /** short label shown in front of the text, such as "SOUND OFF" */
    tag?: string;
}

/** Message priorities: a higher one hides the lower ones until it is cleared */
export const Priority = {
    event: 10,
    sound: 50,
    connection: 80,
} as const;

const messages = new Map<string, Message>();
let flashTimer: ReturnType<typeof setTimeout> | undefined;

function render() {
    const line = document.getElementById("statusLine");
    if (!line) return;
    let top: Message | undefined;
    for (const message of messages.values()) {
        if (!top || message.priority >= top.priority) top = message;
    }
    if (line.textContent !== (top?.text ?? "")) {
        line.textContent = top?.text ?? "";
        // only messages with a priority are news; the standing line (priority 0) isn't announced
        const announce = document.getElementById("statusAnnounce");
        if (announce && top && top.priority > 0) announce.textContent = top.text;
    }
    if (top && top.tone !== "info") line.dataset.tone = top.tone;
    else delete line.dataset.tone;
    if (top?.tag) line.dataset.tag = top.tag;
    else delete line.dataset.tag;
}

export const Status = {
    set(key: string, text: string, priority: number, tone: Tone = "info", tag?: string) {
        messages.set(key, {text, tone, priority, tag});
        render();
    },
    clear(key: string) {
        if (messages.delete(key)) render();
    },
    has(key: string) {
        return messages.has(key);
    },
    /** A short-lived notice such as "Alex joined" */
    flash(text: string, ms = 6000) {
        clearTimeout(flashTimer);
        Status.set("event", text, Priority.event);
        flashTimer = setTimeout(() => Status.clear("event"), ms);
    },
};

export type FaviconState = "idle" | "on-air" | "muted" | "problem";

const FAVICON_COLORS: Record<FaviconState, string> = {
    "idle": "#f2efe9",
    "on-air": "#ff7a1a",
    "muted": "#5b616a",
    "problem": "#ff6b6b",
};

let lastFavicon: FaviconState | null = null;

/** Draws the tab icon: a charcoal square with a coloured signal block, slashed when muted */
export function setFavicon(state: FaviconState) {
    if (state === lastFavicon) return;
    lastFavicon = state;
    const color = FAVICON_COLORS[state];
    const slash = state === "muted"
        ? `<path d="M7 25 25 7" stroke="#f2efe9" stroke-width="3.5" stroke-linecap="square"/>`
        : "";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">`
        + `<rect width="32" height="32" fill="#141619"/>`
        + `<rect x="5" y="19" width="5" height="8" fill="${color}"/>`
        + `<rect x="13.5" y="13" width="5" height="14" fill="${color}"/>`
        + `<rect x="22" y="6" width="5" height="21" fill="${color}"/>`
        + slash + `</svg>`;
    const link = document.getElementById("favicon") as HTMLLinkElement | null;
    if (link) link.href = "data:image/svg+xml," + encodeURIComponent(svg);
}

export function setTitle(title: string) {
    if (document.title !== title) document.title = title;
}
