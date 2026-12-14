import type {AppUI} from "../interfaces/app-ui";
import {PeerConnection} from "../audio/peer-connection";
import {RoomJoin} from "../signaling/handlers";
import {io, type Socket} from "socket.io-client";
import {ServerConfig} from "../configs/server-config";
import {Signaling} from "../signaling/signaling";
import {ClientPositions, Position} from "../position/client-positions";
import {BindStreamAnimation} from "./visualization";
import * as jdenticon from "jdenticon";
import {getUrlParam} from "../configs/url-params";

export const RECONNECTING_MESSAGE = "Lost connection to the server, reconnecting...";

/**
 * Class that takes care of all the frontend UI update logic and state
 */
export class UIManager {
    static appUI: AppUI;
    static inRoom: boolean = false;
    static buttonsBound = false;
    static pfpUrl: string = "";
    static collectStats: boolean = getUrlParam("stats") !== null;
    static autoJoin: boolean = false;

    static Initialize() {
        UIManager.appUI = {
            localVisualization: document.getElementById('localVisualization') as HTMLCanvasElement,
            localAudio: document.getElementById('localAudio') as HTMLAudioElement,
            audioMenu: document.getElementById('audio-menu') as HTMLDivElement,
            nameInput: document.getElementById('name') as HTMLInputElement,
            passwordInput: document.getElementById("password") as HTMLInputElement,
            roomIDInput: document.getElementById("roomID") as HTMLInputElement,
            roomList: document.getElementById("roomList") as HTMLDivElement,
            errorMsgLabel: document.getElementById("errorMsg") as HTMLDivElement,
            peerContainer: document.getElementById("peerContainer") as HTMLDivElement,
            audioCtx: undefined,
            localAudioStream: undefined,
        }
        this.setPfp();
    }

    /**
     * reads the pfp_url from the url and displays it
     */
    static setPfp() {
        UIManager.pfpUrl = getUrlParam("pfp_url") ?? "";
        if (UIManager.pfpUrl.length > 6) {
            const pfp = document.createElement("img");
            pfp.classList.add("pfp");
            pfp.height = 64;
            pfp.width = 64;
            pfp.src = UIManager.pfpUrl;
            UIManager.appUI.audioMenu.append(pfp);
        } else {
            const pfp: SVGSVGElement = document.createElementNS(
                "http://www.w3.org/2000/svg",
                "svg"
            );

            pfp.classList.add("pfp");
            pfp.setAttribute("width", "70");
            pfp.setAttribute("height", "70");

            pfp.style.borderRadius = "50%";
            pfp.style.overflow = "hidden";

            UIManager.appUI.audioMenu.append(pfp);

            jdenticon.update(pfp, UIManager.appUI.nameInput.value);

            UIManager.appUI.nameInput.onchange = (e) => {
                jdenticon.update(pfp, UIManager.appUI.nameInput.value);
            }
        }
    }

    /**
     * Reads values from the url and fills them into the input fields
     * @constructor
     */
    static PrefillFieldsFromUrl() {
        UIManager.appUI.nameInput.value = getUrlParam("username") ?? "";
        UIManager.appUI.roomIDInput.value = getUrlParam("room_id") ?? "";
        UIManager.appUI.passwordInput.value = getUrlParam("password", "password-INSECURE") ?? "";
    }

    /**
     * Binds the logic that has to happen before and after "Initialize" button click
     * @param peerConnections
     * @param peerPositions
     * @param positionsSocket
     * @constructor
     */
    static async EnableInitButton(peerConnections: { [p: string]: PeerConnection }, peerPositions: {
        [p: string]: Position
    }, positionsSocket: ClientPositions) {
        const comm: Socket = io(ServerConfig.url, {
            transports: ['websocket', 'polling'],
            withCredentials: true,
        });

        let signaling: Signaling = new Signaling(comm);
        comm.on("disconnect", () => {
            if (signaling.joinPayload) {
                UIManager.appUI.errorMsgLabel.innerText = RECONNECTING_MESSAGE;
            }
        });
        signaling.Send({type: "listRooms", payload: {}});
        signaling.BindEvents({}, peerConnections, {}, positionsSocket);

        // connection statistics are collected only when the page is opened with the "stats" parameter
        if (UIManager.collectStats) {
            let downloadStatsButton = document.getElementById("downloadStatsButton") as HTMLButtonElement;
            downloadStatsButton.addEventListener('click', async e => {
                DownloadStats(signaling);
            });
            downloadStatsButton.style.display = "block";
        }

        let initButton = document.getElementById("initButton") as HTMLButtonElement;
        initButton.addEventListener('click', async e => {
            try {
                await this.initAudio();
                this.EnableJoinButton(peerConnections, peerPositions, positionsSocket, signaling);
                initButton.style.display = "none";
                if (UIManager.autoJoin) {
                    (document.getElementById("joinRoomButton") as HTMLButtonElement).click();
                }
            } catch (err) {
                this.appUI.errorMsgLabel.innerText = `init failed: ${(err as Error)?.message ?? err}`;
            }
        })


        initButton.style.display = "block";
    }

    /**
     * Initializes the user audio and its visualization
     */
    static async initAudio() {
        this.appUI.audioCtx = new AudioContext();
        this.ensureAudioRunning(this.appUI.audioCtx);
        // voice processing is on by default - without it, anyone on speakers echoes everyone else back.
        // Headphone users can turn it off for more natural, stereo sound.
        const processing = (document.getElementById("voiceProcessing") as HTMLInputElement | null)?.checked ?? true;
        const stream = await navigator.mediaDevices
            .getUserMedia({
                audio: {
                    echoCancellation: processing,
                    noiseSuppression: processing,
                    autoGainControl: processing,
                    // echo cancellation works on mono audio
                    channelCount: processing ? 1 : 2,
                    sampleRate: 48000,
                    sampleSize: 16,
                }
            })
        BindStreamAnimation(stream, this.appUI.audioCtx!);
        this.appUI.localAudioStream = stream;
        (document.getElementById("voiceProcessing")?.parentElement as HTMLElement | null)?.style.setProperty("display", "none");
        this.EnableMuteButton(stream);
    }

    /**
     * Browsers keep audio suspended until the user interacts with the page (e.g. when the page joined
     * automatically) - ask for a click and resume then
     */
    static ensureAudioRunning(audioCtx: AudioContext) {
        if (audioCtx.state !== "suspended") return;
        const hint = "Click anywhere to enable sound";
        UIManager.appUI.errorMsgLabel.innerText = hint;
        const onClick = async (event: MouseEvent) => {
            // autojoin clicks the buttons programmatically - only a real user click unlocks audio
            if (!event.isTrusted) return;
            document.removeEventListener("click", onClick);
            await audioCtx.resume();
            if (UIManager.appUI.errorMsgLabel.innerText === hint) UIManager.appUI.errorMsgLabel.innerText = "";
        };
        document.addEventListener("click", onClick);
    }

    /**
     * Initializes audio and joins the room filled in from the URL without waiting for the user
     */
    static AutoJoin() {
        UIManager.autoJoin = true;
        (document.getElementById("initButton") as HTMLButtonElement).click();
    }

    /**
     * Shows the button muting the own microphone (the track stays live, it just sends silence)
     */
    static EnableMuteButton(stream: MediaStream) {
        const muteButton = document.getElementById("muteButton") as HTMLButtonElement;
        const setMuted = (muted: boolean) => {
            stream.getAudioTracks().forEach(track => track.enabled = !muted);
            muteButton.innerText = muted ? "Unmute microphone" : "Mute microphone";
            muteButton.classList.toggle("muted", muted);
            UIManager.appUI.localVisualization.style.opacity = muted ? "0.3" : "1";
        };
        muteButton.addEventListener("click", () => setMuted(stream.getAudioTracks()[0]?.enabled ?? false));
        muteButton.style.display = "block";
    }

    /**
     * Updates the list of rooms from the provided roomsList
     * @param roomsList
     */
    static updateRoomsList(roomsList: any) {
        document.getElementById("rooms-list")?.replaceChildren(...roomsList.map(
            (room: { roomID: string, numberOfUsers: number }) => {
                let div = document.createElement("div");
                div.innerText = `${room.roomID} : ${room.numberOfUsers} users connected`;
                let button = document.createElement("button");
                button.innerText = "Join room";
                button.classList.add("menu-button");
                button.addEventListener("click", async () => {
                    const params = new URLSearchParams({username: UIManager.appUI.nameInput.value, room_id: room.roomID, autojoin: "true"});
                    window.open(`${window.location.origin}/?${params}`, "_blank");
                })
                div.appendChild(button);
                return div;
            }))
    }

    /**
     * Binds the logic for clicking the "Join" button and makes it visible
     * @param peerConnections
     * @param peerPositions
     * @param positionsSocket
     * @param signaling
     * @constructor
     */
    static EnableJoinButton(peerConnections: { [p: string]: PeerConnection }, peerPositions: {
                                [p: string]: Position
                            }, positionsSocket: ClientPositions,
                            signaling: Signaling) {
        let joinButton = document.getElementById("joinRoomButton") as HTMLButtonElement;

        if (!this.buttonsBound) {
            joinButton.addEventListener('click', e => {
                joinButton.style.display = "none";
                RoomJoin(signaling, peerConnections, peerPositions, positionsSocket);
            });
        }
        joinButton.style.display = "block";
    }

    /**
     * binds the logic for the "Leave" button and makes it visible
     * @param signaling
     * @constructor
     */
    static EnableDisconnectButton(signaling: Signaling) {
        let disconnectButton = document.getElementById("leaveRoomButton") as HTMLButtonElement;

        disconnectButton.addEventListener('click', async e => {
            signaling.Send({type: "roomLeave"});
            window.location.reload();
        })

        disconnectButton.style.display = "block";
    }
}

/**
 * Downloads all the stats collected in signaling
 * @param signaling
 * @constructor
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


export function CreatePeerUI(id: string, pfpUrl: string, username: string): [HTMLAudioElement, HTMLCanvasElement] {
    const peerContainer = document.createElement("div");
    peerContainer.classList.add("roomBound");
    peerContainer.style.position = "relative";
    peerContainer.id = "peerContainer-" + id;
    const peerVisualizationContainer = document.createElement("div");
    peerVisualizationContainer.style.position = "relative";
    const remoteVideo = document.createElement("canvas");
    remoteVideo.width = 128;
    remoteVideo.height = 128;
    remoteVideo.style.display = "block";

    const remoteAudio: HTMLAudioElement = document.createElement("audio");

    remoteVideo.id = "remoteVideo-" + id;
    remoteVideo.classList.add("roomBound");
    remoteAudio.id = "remoteAudio-" + id;

    remoteAudio.autoplay = true;
    remoteAudio.muted = false;
    remoteAudio.classList.add("roomBound");

    let pfp: HTMLImageElement | SVGSVGElement;
    if (pfpUrl != "" && pfpUrl != undefined) {
        pfp = document.createElement("img");
        pfp.classList.add("pfp");
        pfp.height = 64;
        pfp.width = 64;
        pfp.src = pfpUrl;
    } else {
        pfp = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "svg"
        );

        pfp.classList.add("pfp");
        pfp.setAttribute("width", "70");
        pfp.setAttribute("height", "70");

        pfp.style.borderRadius = "50%";
        pfp.style.overflow = "hidden";
    }

    const latency = document.createElement("div");
    latency.id = "latency-" + id;
    latency.innerText = username;
    latency.style.textAlign = "center";
    latency.classList.add("latency");


    if (UIManager.appUI.peerContainer) {
        peerVisualizationContainer.append(remoteAudio, remoteVideo);
        if (pfpUrl == "" || pfpUrl == undefined) jdenticon.update(pfp, username);
        peerVisualizationContainer.append(pfp);
        peerContainer.append(peerVisualizationContainer);
        peerContainer.append(latency);
        UIManager.appUI.peerContainer.appendChild(peerContainer);
    }

    return [remoteAudio, remoteVideo];

}
