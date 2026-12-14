import type {AppUI} from "../interfaces/app-ui";
import {HandleUserDisconnect, RoomJoin} from "../signaling/handlers";
import {Signaling} from "../signaling/signaling";
import {BindStreamAnimation} from "./visualization";
import {getUrlParam} from "../configs/url-params";
import {createAvatar, PeerRow} from "./peer-row";
import {Priority, setFavicon, setTitle, Status} from "./status";

const RECONNECTING_MESSAGE = "Lost connection to the server, reconnecting…";
const SOUND_MESSAGE = "Click anywhere on this page to hear the others. Your browser blocks sound until you do.";

/**
 * idle: the join form; joining: waiting for the microphone and the server; in-room;
 * reconnecting: lost the signaling server while in a room; left: left the room on purpose
 */
export type PageState = "idle" | "joining" | "in-room" | "reconnecting" | "left";

interface OpenRoom {
    roomID: string;
    numberOfUsers: number;
}

const ROOM_HINT = "Same name as your friends. A new name starts a new room.";
const GENERATED_NAME = /^user-[a-z0-9]{8}$/;
/** touch screens have no M key to press */
const touchOnly = () => matchMedia("(pointer: coarse) and (hover: none)").matches;
let roomHintTimer: ReturnType<typeof setTimeout> | undefined;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Class that takes care of all the frontend UI update logic and state
 */
export class UIManager {
    static appUI: AppUI;
    static signaling: Signaling;
    static state: PageState = "idle";
    static pfpUrl: string = "";
    static collectStats: boolean = getUrlParam("stats") !== null;
    static muted = false;
    static gameLinked = false;
    static soundLocked = false;
    static roomName = "";
    static openRooms: OpenRoom[] = [];
    static readonly peers = new Map<string, PeerRow>();
    private static stopMeter: (() => void) | undefined;
    /** whether the join was started from a control the user is focused on (and focus should follow) */
    private static focusAfterJoin = false;
    /** the last join was refused or failed: the band, tab and strip keep saying so until the next try */
    static joinFailed = false;
    /** the user cancelled a join that may still be answered by the server */
    private static joinCancelled = false;
    private static stateBeforeJoin: PageState = "idle";

    static Initialize() {
        const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
        UIManager.appUI = {
            nameInput: byId("name"),
            passwordInput: byId("password"),
            roomIDInput: byId("roomID"),
            roomHint: byId("roomHint"),
            errorMsgLabel: byId("errorMsg"),
            joinForm: byId("joinForm"),
            joinButton: byId("joinRoomButton"),
            muteButton: byId("muteButton"),
            peerContainer: byId("peerContainer"),
            audioCtx: undefined,
            localAudioStream: undefined,
        };
        UIManager.pfpUrl = getUrlParam("pfp_url") ?? "";
        UIManager.setMuted(false);
        UIManager.setGameLinked(false, true);
    }

    /**
     * Reads values from the url and fills them into the input fields
     */
    static PrefillFieldsFromUrl() {
        UIManager.appUI.nameInput.value = getUrlParam("username") ?? readStoredName();
        UIManager.appUI.roomIDInput.value = getUrlParam("room_id") ?? "";
        UIManager.appUI.passwordInput.value = getUrlParam("password", "password-INSECURE") ?? "";
        UIManager.updateRoomHint();
    }

    /**
     * Binds every control on the page
     */
    static Bind(signaling: Signaling) {
        UIManager.signaling = signaling;
        const ui = UIManager.appUI;

        signaling.transport.communicator.on("disconnect", () => {
            if (signaling.joinPayload) {
                UIManager.setState("reconnecting");
                Status.set("connection", RECONNECTING_MESSAGE, Priority.connection, "problem");
            }
        });
        // the server can't be reached at all (down, offline, blocked): say so instead of waiting silently
        const socket = signaling.transport.communicator;
        socket.on("connect_error", () => {
            if (!Status.has("connection")) {
                Status.set("server", "Can't reach the Yappr server. Retrying…", Priority.connection, "problem");
            }
        });
        socket.on("connect", () => Status.clear("server"));
        signaling.Send({type: "listRooms", payload: {}});
        // keep the open rooms fresh while someone is choosing one
        setInterval(() => {
            if ((UIManager.state === "idle" || UIManager.state === "left") && !document.hidden) signaling.Send({type: "listRooms", payload: {}});
        }, 10000);

        ui.joinForm.addEventListener("submit", event => {
            event.preventDefault();
            void UIManager.Join();
        });
        ui.roomIDInput.addEventListener("input", () => {
            UIManager.updateRoomHint(false);
            UIManager.clearJoinFailure();
        });
        ui.roomIDInput.addEventListener("change", () => UIManager.updateRoomHint());
        document.getElementById("gameLink")!.addEventListener("click", () => Status.flash(gameLinkExplanation(UIManager.gameLinked), 10000));
        // fixing a field clears its error
        ui.joinForm.addEventListener("input", event => {
            const field = event.target as HTMLInputElement;
            if (field.getAttribute("aria-invalid") !== "true") return;
            field.removeAttribute("aria-invalid");
            UIManager.showFormError("");
        });

        ui.muteButton.addEventListener("click", () => UIManager.setMuted(!UIManager.muted));
        document.addEventListener("keydown", event => {
            if (event.key.toLowerCase() !== "m" || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
            const target = event.target as HTMLElement | null;
            if (target?.closest("input, textarea, select, [contenteditable]")) return;
            if (UIManager.state !== "in-room" && UIManager.state !== "reconnecting") return;
            event.preventDefault();
            UIManager.setMuted(!UIManager.muted);
        });

        const live = document.getElementById("voiceProcessingLive") as HTMLInputElement;
        live.addEventListener("change", () => void UIManager.setVoiceProcessing(live.checked));

        (document.getElementById("leaveRoomButton") as HTMLButtonElement).addEventListener("click", () => UIManager.Leave());
        (document.getElementById("rejoinButton") as HTMLButtonElement).addEventListener("click", () => void UIManager.Join());
        (document.getElementById("cancelJoinButton") as HTMLButtonElement).addEventListener("click", () => UIManager.cancelJoin());
        (document.getElementById("otherRoomButton") as HTMLButtonElement).addEventListener("click", () => {
            UIManager.clearJoinFailure();
            UIManager.setState("idle");
            signaling.Send({type: "listRooms", payload: {}});
            ui.roomIDInput.focus();
            ui.roomIDInput.select();
        });

        document.querySelectorAll<HTMLButtonElement>(".copy-invite").forEach(button =>
            button.addEventListener("click", () => void UIManager.copyInvite()));

        // connection statistics are collected only when the page is opened with the "stats" parameter
        if (UIManager.collectStats) {
            const downloadStatsButton = document.getElementById("downloadStatsButton") as HTMLButtonElement;
            downloadStatsButton.addEventListener("click", () => DownloadStats(signaling));
            downloadStatsButton.classList.remove("hidden");
            downloadStatsButton.style.display = "block";
        }

        // sorts the people by distance every few seconds, without moving a row someone is using
        setInterval(() => UIManager.sortPeers(), 2000);
    }

    static setState(state: PageState) {
        UIManager.state = state;
        document.body.dataset.state = state;
        const button = UIManager.appUI.joinButton;
        button.disabled = state === "joining";
        button.textContent = state === "joining" ? "Joining…" : "Join";
        UIManager.refreshChrome();
    }

    /**
     * The room band, people count, tab title and favicon: everything readable at a glance
     */
    static refreshChrome() {
        const {state, roomName, muted} = UIManager;
        const inRoom = state === "in-room" || state === "reconnecting";
        const count = UIManager.peers.size + 1;
        const channel = document.getElementById("channelName")!;
        const failed = state === "idle" && UIManager.joinFailed;
        const shownName = state === "idle" && !failed ? "Tune in" : roomName;
        if (channel.textContent !== shownName) channel.textContent = shownName;
        // long room names step down so they don't push the page around
        channel.dataset.size = shownName.length > 24 ? "s" : shownName.length > 12 ? "m" : "l";

        const countEl = document.getElementById("peopleCount")!;
        countEl.hidden = !inRoom;
        document.getElementById("peopleNumber")!.textContent = String(count);
        document.getElementById("peopleWord")!.textContent = count === 1 ? "person" : "people";
        document.getElementById("peopleHeading")!.textContent = inRoom || state === "joining" ? "In this room" : "Open rooms";
        document.querySelectorAll(".room-ref").forEach(el => el.textContent = roomName);

        Status.set("base", baseMessage(state, roomName, UIManager.gameLinked), 0);

        const noGame = UIManager.gameLinked ? "" : " · No game";
        if (failed) {
            setTitle(`Can't join ${roomName} · Yappr`);
            setFavicon("problem");
        } else if (state === "idle") {
            setTitle("Yappr");
            setFavicon("idle");
        } else if (state === "joining") {
            setTitle(`Joining ${roomName}… · Yappr`);
            setFavicon("idle");
        } else if (state === "left") {
            setTitle(`Left ${roomName} · Yappr`);
            setFavicon("idle");
        } else if (state === "reconnecting") {
            setTitle(`Reconnecting… · ${roomName} · Yappr`);
            setFavicon("problem");
        } else if (UIManager.soundLocked) {
            setTitle(`Click to hear · ${roomName} · Yappr`);
            setFavicon("problem");
        } else {
            setTitle(`${muted ? "Muted" : "On air"} · ${roomName} (${count})${noGame} · Yappr`);
            setFavicon(muted ? "muted" : "on-air");
        }
    }

    /**
     * Asks for the microphone (first time only) and joins the room from the form
     */
    static async Join() {
        const ui = UIManager.appUI;
        if (UIManager.state === "joining" || UIManager.state === "in-room" || UIManager.state === "reconnecting") return;
        const previous = UIManager.state;
        UIManager.stateBeforeJoin = previous;
        UIManager.joinCancelled = false;
        UIManager.focusAfterJoin = !!document.activeElement?.closest("#joinForm, .left-room, .rooms");
        ui.roomIDInput.value = ui.roomIDInput.value.trim();
        if (!ui.roomIDInput.value) {
            UIManager.showFormError("Type a room name first.", ui.roomIDInput);
            return;
        }
        UIManager.showFormError("");
        UIManager.clearJoinFailure();
        UIManager.roomName = ui.roomIDInput.value;
        UIManager.setState("joining");
        Status.set("connection", `Joining ${UIManager.roomName}…`, Priority.connection);
        try {
            if (!ui.localAudioStream) await UIManager.initAudio();
        } catch (err) {
            if (UIManager.joinCancelled) return;
            Status.clear("connection");
            UIManager.failJoin(microphoneErrorText(err));
            return;
        }
        // cancelled while the browser was asking for the microphone
        if (UIManager.joinCancelled) {
            UIManager.releaseMicrophone();
            return;
        }
        RoomJoin(UIManager.signaling);
    }

    /** Stops waiting for the microphone or the server and goes back to where the join started */
    static cancelJoin() {
        if (UIManager.state !== "joining") return;
        UIManager.joinCancelled = true;
        UIManager.signaling.joinPayload = null;
        Status.clear("connection");
        const back = UIManager.stateBeforeJoin === "left" ? "left" : "idle";
        UIManager.setState(back);
        Status.flash("Join cancelled.");
        if (back === "left") (document.getElementById("rejoinButton") as HTMLButtonElement).focus();
        else UIManager.appUI.roomIDInput.focus();
    }

    /** A join didn't happen: back to the form, and the band, tab and strip say so */
    private static failJoin(message: string, field?: HTMLInputElement) {
        UIManager.joinFailed = true;
        Status.set("join", `Couldn't join ${UIManager.roomName}. ${message}`, Priority.connection, "problem");
        UIManager.setState("idle");
        UIManager.showFormError(message, field);
    }

    private static clearJoinFailure() {
        if (!UIManager.joinFailed) return;
        UIManager.joinFailed = false;
        Status.clear("join");
        UIManager.refreshChrome();
    }

    /**
     * Joins the room filled in from the URL without waiting for the user
     */
    static AutoJoin() {
        void UIManager.Join();
    }

    /**
     * Initializes the user audio and the mic key meter
     */
    static async initAudio() {
        // created before awaiting the microphone, while the click that started the join still counts as a gesture
        const audioCtx = UIManager.appUI.audioCtx ?? new AudioContext();
        UIManager.appUI.audioCtx = audioCtx;
        const processing = (document.getElementById("voiceProcessing") as HTMLInputElement).checked;
        (document.getElementById("voiceProcessingLive") as HTMLInputElement).checked = processing;
        UIManager.useStream(await getMicrophone(processing));
        // only now is there anything to hear; a refused microphone must not leave a "click to hear" behind
        UIManager.ensureAudioRunning(audioCtx);
    }

    private static useStream(stream: MediaStream) {
        UIManager.stopMeter?.();
        UIManager.appUI.localAudioStream = stream;
        Status.clear("mic");
        // the microphone was unplugged or taken by the system
        stream.getAudioTracks().forEach(track => track.addEventListener("ended", () => {
            if (UIManager.appUI.localAudioStream !== stream) return;
            Status.set("mic", "Your microphone stopped. Plug it back in, then leave and rejoin.", Priority.connection, "problem");
        }));
        stream.getAudioTracks().forEach(track => track.enabled = !UIManager.muted);
        const meter = UIManager.appUI.muteButton.querySelector(".meter") as HTMLElement;
        UIManager.stopMeter = BindStreamAnimation(stream, UIManager.appUI.audioCtx!, meter);
    }

    private static releaseMicrophone() {
        UIManager.stopMeter?.();
        UIManager.stopMeter = undefined;
        const stream = UIManager.appUI.localAudioStream;
        UIManager.appUI.localAudioStream = undefined;
        stream?.getTracks().forEach(track => track.stop());
        Status.clear("mic");
    }

    /**
     * Browsers keep audio suspended until the user interacts with the page (e.g. when the page joined
     * automatically) - ask for a click and resume then
     */
    static ensureAudioRunning(audioCtx: AudioContext) {
        if (audioCtx.state !== "suspended" || UIManager.soundLocked) return;
        UIManager.soundLocked = true;
        UIManager.peers.forEach(row => row.setSoundOff(true));
        Status.set("sound", SOUND_MESSAGE, Priority.sound, "attention", "SOUND OFF");
        UIManager.refreshChrome();
        const onClick = async (event: MouseEvent | KeyboardEvent) => {
            // autojoin clicks the buttons programmatically - only a real user gesture unlocks audio
            if (!event.isTrusted) return;
            document.removeEventListener("click", onClick);
            document.removeEventListener("keydown", onClick);
            await audioCtx.resume();
            UIManager.soundLocked = false;
            UIManager.peers.forEach(row => row.setSoundOff(false));
            Status.clear("sound");
            UIManager.refreshChrome();
        };
        document.addEventListener("click", onClick);
        document.addEventListener("keydown", onClick);
    }

    /**
     * Mutes the own microphone (the track stays live, it just sends silence)
     */
    static setMuted(muted: boolean) {
        UIManager.muted = muted;
        UIManager.appUI.localAudioStream?.getAudioTracks().forEach(track => track.enabled = !muted);
        const button = UIManager.appUI.muteButton;
        button.setAttribute("aria-pressed", String(muted));
        button.querySelector(".mic-label")!.textContent = muted ? "Muted" : "Mic on";
        const key = touchOnly() ? "Tap" : "Press M";
        button.querySelector(".mic-hint")!.textContent = muted ? `Nobody hears you. ${key} to talk` : `${key} to mute`;
        button.querySelector("use")!.setAttribute("href", muted ? "#i-mic-off" : "#i-mic");
        UIManager.refreshChrome();
    }

    /**
     * Switches echo cancellation / noise suppression in the middle of a call: gets a new microphone
     * track and swaps it into every connection
     */
    static async setVoiceProcessing(on: boolean) {
        if (!UIManager.appUI.localAudioStream) return;
        (document.getElementById("voiceProcessing") as HTMLInputElement).checked = on;
        let stream: MediaStream;
        try {
            stream = await getMicrophone(on);
        } catch (err) {
            Status.flash(microphoneErrorText(err));
            return;
        }
        const track = stream.getAudioTracks()[0];
        const old = UIManager.appUI.localAudioStream;
        UIManager.useStream(stream);
        for (const pc of Object.values(UIManager.signaling.peerConnections)) {
            const sender = pc.getSenders().find(s => s.track?.kind === "audio");
            await sender?.replaceTrack(track);
        }
        old.getTracks().forEach(t => t.stop());
        Status.flash(on ? "Echo cancellation on." : "Echo cancellation off. Use headphones so others don't hear an echo.");
    }

    /** The server confirmed the join */
    static onJoined(memberCount: number, roomName?: string) {
        // the user cancelled while the server was still letting them in: leave again right away
        if (UIManager.state !== "joining" && UIManager.state !== "reconnecting") {
            UIManager.joinCancelled = false;
            UIManager.signaling.Send({type: "roomLeave"});
            return;
        }
        // the server ignores case in room names and answers with the room's own spelling
        if (roomName) UIManager.roomName = roomName;
        const wasReconnecting = UIManager.state === "reconnecting";
        Status.clear("connection");
        UIManager.showFormError("");
        const name = UIManager.signaling.joinPayload?.name ?? UIManager.appUI.nameInput.value;
        const generated = GENERATED_NAME.test(name);
        if (!generated) storeName(name);
        document.getElementById("selfName")!.textContent = name;
        document.getElementById("selfAvatar")!.replaceChildren(createAvatar(name, UIManager.pfpUrl));
        // the user's Join / Rejoin button just disappeared: keep keyboard focus on the page's main control
        // (an autojoined page nobody touched keeps focus where it is)
        UIManager.setState("in-room");
        const focused = document.activeElement;
        if (UIManager.focusAfterJoin && (!focused || focused === document.body)) UIManager.appUI.muteButton.focus();
        UIManager.focusAfterJoin = false;
        const others = memberCount - 1;
        // nobody typed a name, so one was made up: say so, others see it
        const as = generated ? ` as ${name}. Type a name before joining to pick your own` : "";
        if (wasReconnecting) {
            Status.flash("Back online.");
        } else if (others === 0) {
            Status.flash(`You're the first one in ${UIManager.roomName}${as}.`, generated ? 12000 : 6000);
        } else {
            Status.flash(`You're in ${UIManager.roomName} with ${plural(others, "other person", "other people")}${as}.`, generated ? 12000 : 6000);
        }
    }

    /** The server refused the join (or something else went wrong) */
    static onServerError(message: string) {
        const ui = UIManager.appUI;
        if (UIManager.state === "in-room") {
            Status.flash(message);
            return;
        }
        // the answer to a join the user already cancelled
        if (UIManager.joinCancelled && UIManager.state !== "joining") {
            UIManager.joinCancelled = false;
            return;
        }
        if (UIManager.state === "reconnecting") UIManager.dropAllPeers();
        // whatever the refusal, "Joining…" is over
        Status.clear("connection");
        if (message === "Invalid password") {
            UIManager.failJoin("Wrong password. Ask whoever started the room.", ui.passwordInput);
            // the room exists after all, it just isn't listed
            ui.roomHint.textContent = "This room exists and has a password.";
            delete ui.roomHint.dataset.tone;
        } else {
            UIManager.failJoin(serverErrorText(message));
        }
    }

    /** Shows a form error under the field it is about (or above Join), and clears every other one */
    static showFormError(message: string, field?: HTMLInputElement) {
        const ui = UIManager.appUI;
        const error = ui.errorMsgLabel;
        for (const input of ui.joinForm.querySelectorAll("input")) {
            input.removeAttribute("aria-invalid");
            const describedBy = (input.getAttribute("aria-describedby") ?? "").split(" ").filter(id => id && id !== error.id);
            if (describedBy.length) input.setAttribute("aria-describedby", describedBy.join(" "));
            else input.removeAttribute("aria-describedby");
        }
        error.textContent = message;
        if (field && message) {
            field.closest(".field")!.after(error);
            field.setAttribute("aria-invalid", "true");
            field.setAttribute("aria-describedby", `${field.getAttribute("aria-describedby") ?? ""} ${error.id}`.trim());
            field.focus();
            field.select();
        } else {
            ui.joinButton.before(error);
        }
    }

    /**
     * Leaves the room in place: closes every connection and releases the microphone
     */
    static Leave() {
        const signaling = UIManager.signaling;
        signaling.joinPayload = null;
        signaling.Send({type: "roomLeave"});
        UIManager.dropAllPeers();
        UIManager.releaseMicrophone();
        Status.clear("connection");
        Status.clear("event");
        UIManager.setState("left");
        signaling.Send({type: "listRooms", payload: {}});
        (document.getElementById("rejoinButton") as HTMLButtonElement).focus();
    }

    private static dropAllPeers() {
        for (const id of Object.keys(UIManager.signaling.peerConnections)) {
            HandleUserDisconnect(UIManager.signaling, id, false);
        }
    }

    /** A connection to someone started: their row appears right away, in a connecting state */
    static addPeer(row: PeerRow) {
        UIManager.peers.set(row.id, row);
        row.setSoundOff(UIManager.soundLocked);
        UIManager.appUI.peerContainer.append(row.root);
        if (UIManager.state === "in-room") Status.flash(`${row.username} joined.`);
        UIManager.refreshChrome();
    }

    static removePeer(id: string, announce: boolean) {
        const row = UIManager.peers.get(id);
        UIManager.peers.delete(id);
        document.getElementById("peerContainer-" + id)?.remove();
        if (row && announce && UIManager.state === "in-room") Status.flash(`${row.username} left.`);
        UIManager.refreshChrome();
    }

    private static sortPeers() {
        const list = UIManager.appUI.peerContainer;
        // a row someone is about to click or is focused on must not move away under them
        if (UIManager.peers.size < 2 || list.contains(document.activeElement) || list.matches(":hover")) return;
        const rows = [...UIManager.peers.values()];
        const sorted = [...rows].sort((a, b) => a.distance - b.distance);
        const current = Array.from(list.children);
        if (sorted.every((row, i) => current[i] === row.root)) return;
        list.append(...sorted.map(row => row.root));
    }

    static setGameLinked(linked: boolean, force = false) {
        if (linked === UIManager.gameLinked && !force) return;
        const wasLinked = UIManager.gameLinked;
        UIManager.gameLinked = linked;
        const chip = document.getElementById("gameLink")!;
        chip.dataset.linked = String(linked);
        document.body.dataset.linked = String(linked);
        document.getElementById("gameLinkText")!.textContent = linked ? "Game linked" : "No game linked";
        chip.setAttribute("aria-label", `${linked ? "Game linked" : "No game linked"}: what does this mean?`);
        UIManager.refreshChrome();
        if (wasLinked && !linked && UIManager.state === "in-room") {
            Status.flash("Lost the link to your game. Everyone plays at full volume until it's back.");
        }
    }

    /**
     * Copies a link that opens this page with the room filled in. The room goes in the URL fragment,
     * which browsers never send to a server; the password is never part of the link.
     */
    static async copyInvite() {
        const url = `${location.origin}${location.pathname}#${new URLSearchParams({room_id: UIManager.roomName})}`;
        const note = UIManager.appUI.passwordInput.value ? " Tell them the password separately." : "";
        try {
            await navigator.clipboard.writeText(url);
            Status.flash(`Invite link copied.${note}`);
        } catch {
            // clipboard blocked (e.g. plain http): show the link so it can be copied by hand
            Status.flash(`Copy this link: ${url}${note}`, 20000);
        }
    }

    /**
     * Updates the list of open rooms
     */
    static updateRoomsList(roomsList: OpenRoom[]) {
        UIManager.openRooms = roomsList;
        const list = document.getElementById("rooms-list")!;
        // rows are updated in place, so a focused or hovered row stays put across refreshes
        const existing = new Map<string, HTMLLIElement>();
        for (const li of Array.from(list.children) as HTMLLIElement[]) existing.set(li.dataset.room!, li);
        const rows = roomsList.map(room => {
            const key = room.roomID.toLowerCase();
            const li = existing.get(key) ?? createRoomRow(room.roomID);
            li.dataset.room = key;
            const people = plural(room.numberOfUsers, "person", "people");
            const peopleEl = li.querySelector(".room-people")!;
            if (peopleEl.textContent !== people) peopleEl.textContent = people;
            li.querySelector("button")!.setAttribute("aria-label", `Join ${room.roomID}, ${people}`);
            return li;
        });
        document.getElementById("openRoomNames")!.replaceChildren(...roomsList.map(room => {
            const option = document.createElement("option");
            option.value = room.roomID;
            return option;
        }));
        const current = Array.from(list.children);
        if (rows.length !== current.length || rows.some((li, i) => current[i] !== li)) {
            const focused = document.activeElement as HTMLElement | null;
            list.replaceChildren(...rows);
            if (focused && list.contains(focused)) focused.focus();
        }
        UIManager.updateRoomHint();
    }

    /** A row of the open rooms list was clicked */
    static joinListedRoom(roomID: string) {
        const ui = UIManager.appUI;
        ui.roomIDInput.value = roomID;
        ui.passwordInput.value = "";
        UIManager.updateRoomHint();
        UIManager.clearJoinFailure();
        void UIManager.Join();
    }

    /**
     * Tells whether the room exists - a typo would silently start an empty room. While typing, the
     * "new room" warning waits for a pause instead of flashing on every keystroke.
     */
    static updateRoomHint(settled = true) {
        const ui = UIManager.appUI;
        clearTimeout(roomHintTimer);
        if (!settled) roomHintTimer = setTimeout(() => UIManager.updateRoomHint(), 700);
        const name = ui.roomIDInput.value.trim();
        const room = UIManager.openRooms.find(r => r.roomID.toLowerCase() === name.toLowerCase());
        ui.roomIDInput.removeAttribute("aria-invalid");
        if (!name) {
            ui.roomHint.textContent = ROOM_HINT;
            delete ui.roomHint.dataset.tone;
        } else if (room) {
            ui.roomHint.textContent = `${plural(room.numberOfUsers, "person", "people")} in this room now.`;
            delete ui.roomHint.dataset.tone;
        } else if (settled) {
            ui.roomHint.textContent = "No open room with this name. Joining starts a new one, unless it has a password.";
            ui.roomHint.dataset.tone = "new";
        } else {
            ui.roomHint.textContent = ROOM_HINT;
            delete ui.roomHint.dataset.tone;
        }
    }
}

const NAME_KEY = "yappr.name";

function readStoredName(): string {
    try {
        return localStorage.getItem(NAME_KEY) ?? "";
    } catch {
        return "";
    }
}

function storeName(name: string) {
    try {
        localStorage.setItem(NAME_KEY, name);
    } catch {
        // storage blocked - the name just isn't remembered
    }
}

function createRoomRow(roomID: string): HTMLLIElement {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "room-row";
    const name = document.createElement("span");
    name.className = "room-name";
    name.dir = "auto";
    name.textContent = roomID;
    const people = document.createElement("span");
    people.className = "room-people";
    const go = document.createElement("span");
    go.className = "room-go";
    go.textContent = "Join";
    go.setAttribute("aria-hidden", "true");
    button.append(name, people, go);
    button.addEventListener("click", () => UIManager.joinListedRoom(roomID));
    li.append(button);
    return li;
}

function gameLinkExplanation(linked: boolean): string {
    return linked
        ? "Your game is sending your position: people sound louder the closer they stand to you, and come from their direction."
        : "No game is sending your position, so everyone sounds equally loud. Start your game with its Yappr integration to hear people by distance.";
}

/** Server refusals in plain words, each with what to do next */
function serverErrorText(message: string): string {
    if (message.startsWith("Room is full")) return `${message}. Try again when someone leaves, or start a new room.`;
    switch (message) {
        case "Join failed":
        case "Invalid join request":
            return "Something went wrong on the server. Press Join to try again.";
        case "Room was closed, try again":
            return "The room closed while you were joining. Press Join to start it again.";
        case "Too many join attempts, wait a moment":
            return "Too many tries in a row. Wait a few seconds, then press Join.";
        case "Server is busy, try again in a moment":
            return "The server is busy. Wait a moment, then press Join.";
        default:
            return message;
    }
}

/** What the status strip says when nothing more important is going on */
function baseMessage(state: PageState, room: string, gameLinked: boolean): string {
    switch (state) {
        case "idle":
            return "Voice chat that follows your game: the closer people are, the louder they sound.";
        case "left":
            return `You left ${room}.`;
        case "in-room":
        case "reconnecting":
            return gameLinked
                ? "Voices come from where people stand in your game."
                : "No game linked, so everyone plays at full volume. Start your game with its Yappr integration to hear people by distance.";
        default:
            return "";
    }
}

function getMicrophone(processing: boolean) {
    // voice processing is on by default - without it, anyone on speakers echoes everyone else back.
    // Headphone users can turn it off for more natural, stereo sound.
    return navigator.mediaDevices.getUserMedia({
        audio: {
            echoCancellation: processing,
            noiseSuppression: processing,
            autoGainControl: processing,
            // echo cancellation works on mono audio
            channelCount: processing ? 1 : 2,
            sampleRate: 48000,
            sampleSize: 16,
        }
    });
}

function microphoneErrorText(err: unknown): string {
    const name = (err as Error)?.name;
    switch (name) {
        case "NotAllowedError":
        case "SecurityError":
            return "Yappr isn't allowed to use your microphone. Click the microphone or lock icon in the address bar, allow it, then press Join again.";
        case "NotFoundError":
        case "OverconstrainedError":
            return "No microphone found. Plug one in, then press Join again.";
        case "NotReadableError":
        case "AbortError":
            return "Your microphone is busy or not responding. Close other apps using it, then press Join again.";
        default:
            return `Couldn't start your microphone (${(err as Error)?.message ?? err}). Press Join to try again.`;
    }
}

/**
 * Downloads all the stats collected in signaling
 */
function DownloadStats(signaling: Signaling) {
    const jsonString = JSON.stringify(signaling.peerStats, null, 2);
    const blob = new Blob([jsonString], {type: "application/json"});
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = `yappr-session-stats-${Date.now()}.json`;

    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

/**
 * Creates and shows the row of a newly connecting peer
 */
export function CreatePeerUI(id: string, pfpUrl: string, username: string): PeerRow {
    const row = new PeerRow(id, username, pfpUrl);
    UIManager.addPeer(row);
    return row;
}
