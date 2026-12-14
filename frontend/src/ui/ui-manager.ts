import type {AppUI} from "../interfaces/app-ui";
import {PeerConnection} from "../audio/peer-connection";
import {RoomJoin} from "../signaling/handlers";
import {io, type Socket} from "socket.io-client";
import {ServerConfig} from "../configs/server-config";
import {Signaling} from "../signaling/signaling";
import {ClientPositions, Position} from "../position/client-positions";
import {BindStreamAnimation} from "./visualization";
import * as jdenticon from "jdenticon";

/**
 * Class that takes care of all the frontend UI update logic and state
 */
export class UIManager {
    static appUI: AppUI;
    static inRoom: boolean = false;
    static buttonsBound = false;
    static pfpUrl: string = "";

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
        const urlParams = new URLSearchParams(window.location.search);

        UIManager.pfpUrl = urlParams.get("pfp_url") ?? "";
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
        const urlParams = new URLSearchParams(window.location.search);
        UIManager.appUI.nameInput.value = urlParams.get("username") ?? "";
        UIManager.appUI.roomIDInput.value = urlParams.get("room_id") ?? "";
        UIManager.appUI.passwordInput.value = urlParams.get("password-INSECURE") ?? "";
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
                UIManager.appUI.errorMsgLabel.innerText = "Lost connection to the server, reconnecting...";
            }
        });
        signaling.Send({type: "listRooms", payload: {}});
        signaling.BindEvents({}, peerConnections, {}, positionsSocket);

        let downloadStatsButton = document.getElementById("downloadStatsButton") as HTMLButtonElement;
        downloadStatsButton.addEventListener('click', async e => {
            DownloadStats(signaling);
        });

        let initButton = document.getElementById("initButton") as HTMLButtonElement;
        initButton.addEventListener('click', async e => {
            try {
                await this.initAudio();
                this.EnableJoinButton(peerConnections, peerPositions, positionsSocket, signaling);
                initButton.style.display = "none";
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
                    window.open(window.location.origin + `/?username=${UIManager.appUI.nameInput.value}&room_id=${room.roomID}&autojoin="true"`, "_blank");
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
                document.getElementById("3DInitButton")!.style.display = "none";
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
