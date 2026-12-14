import {ClientPositions, Position} from "../position/client-positions";
import {UIManager} from "../ui/ui-manager";
import {readLevel, SPEAKING_HOLD_MS, SPEAKING_LEVEL} from "../ui/visualization";
import {Signaling} from "../signaling/signaling";
import {SetPanNodeParams} from "../configs/panner-config";
import type {PeerRow} from "../ui/peer-row";

/**
 * Handles new audio stream - spatial audio, the per-person mute and the on-air / closeness display
 * @param stream
 * @param row the person's row on the page
 * @param id
 * @param signaling
 */
export function HandleNewReceivedStream(stream: MediaStream, row: PeerRow, id: string, signaling: Signaling) {
    const {clientPositions, peerPositions} = signaling;
    // Chrome only feeds WebRTC audio into WebAudio while a (muted) media element plays the stream
    row.audio.muted = true;
    row.audio.srcObject = stream;

    // creates the audio pipeline: source -> panner -> mute gain -> speakers, with a level tap on the source
    const audioCtx = UIManager.appUI.audioCtx;
    if (!audioCtx) return;
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    const panNode = audioCtx.createPanner();
    const muteGain = audioCtx.createGain();

    SetPanNodeParams(panNode);

    source.connect(panNode);
    panNode.connect(muteGain);
    muteGain.connect(audioCtx.destination);
    source.connect(analyser);

    let muted = false;
    row.muteButton.onclick = () => {
        muted = !muted;
        muteGain.gain.setValueAtTime(muted ? 0 : 1, audioCtx.currentTime);
        row.setMuted(muted);
    };

    analyser.fftSize = 512;
    const buffer = new Uint8Array(analyser.fftSize);
    let lastVoice = -Infinity;
    let animationFrame = 0;

    function draw(now: number) {
        if (readLevel(analyser, buffer) > SPEAKING_LEVEL) lastVoice = now;
        row.setSpeaking(now - lastVoice < SPEAKING_HOLD_MS);
        animationFrame = requestAnimationFrame(draw);
    }

    // closeness is shown whether or not the tab is visible (rAF pauses in background tabs)
    const proximityInterval = setInterval(() => {
        UpdatePannerNodeFromPositions(panNode, clientPositions, peerPositions, id);
        const peer = peerPositions[id];
        if (!clientPositions.PositionFormat || !peer?.PositionFormat) {
            row.setProximity(null, 1);
            return;
        }
        const distance = Math.hypot(peer.x - clientPositions.x, peer.y - clientPositions.y, peer.z - clientPositions.z);
        row.setProximity(distance, loudnessAt(panNode, distance));
    }, 250);
    animationFrame = requestAnimationFrame(draw);

    // tear down the whole audio pipeline and the animation when the peer leaves
    signaling.addPeerCleanup(id, () => {
        clearInterval(proximityInterval);
        cancelAnimationFrame(animationFrame);
        source.disconnect();
        panNode.disconnect();
        muteGain.disconnect();
        row.audio.srcObject = null;
    });
}

/**
 * How loud a voice is at the distance, 0..1, following the panner's distance model
 */
export function loudnessAt(panner: PannerNode, distance: number): number {
    const {refDistance: ref, maxDistance: max, rolloffFactor: rolloff, distanceModel} = panner;
    const d = Math.max(distance, ref);
    let gain: number;
    if (distanceModel === "linear") {
        gain = 1 - rolloff * (Math.min(d, max) - ref) / (max - ref);
    } else if (distanceModel === "inverse") {
        gain = ref / (ref + rolloff * (d - ref));
    } else {
        gain = Math.pow(d / ref, -rolloff);
    }
    return Math.max(0, Math.min(1, gain));
}

/**
 * Updates panner node from the client and peer positions.
 * Uses smoothing to make the transition as smooth as possible even with low update rate.
 * @param panner
 * @param clientPositions
 * @param peerPositions
 * @param id
 * @constructor
 */
export function UpdatePannerNodeFromPositions(panner: PannerNode, clientPositions: ClientPositions, peerPositions: {
    [p: string]: Position
}, id: string) {
    const audioCtx = UIManager.appUI.audioCtx!;
    const t = audioCtx.currentTime;
    const listener = audioCtx.listener;
    const zSign = clientPositions.PositionFormat === "mc" ? -1 : 1;

    function smooth(param: AudioParam, value: number) {
        param.cancelScheduledValues(t);
        param.setValueAtTime(param.value, t);
        param.setTargetAtTime(value, t, 0.08);
    }

    if (listener.positionX) {
        smooth(listener.positionX, clientPositions.x);
        smooth(listener.positionY, clientPositions.y);
        smooth(listener.positionZ, clientPositions.z * zSign);
    } else {
        (listener as any).setPosition?.(clientPositions.x, clientPositions.y, clientPositions.z * zSign);
    }

    if (listener.forwardX) {
        smooth(listener.forwardX, clientPositions.heading.x);
        smooth(listener.forwardY, clientPositions.heading.y);
        smooth(listener.forwardZ, clientPositions.heading.z);
    } else {
        (listener as any).setOrientation?.(clientPositions.heading.x, clientPositions.heading.y, clientPositions.heading.z, 0, 1, 0);
    }

    // someone without a game position plays at full volume: put them where the listener is
    const peer = peerPositions[id]?.PositionFormat ? peerPositions[id] : clientPositions;
    smooth(panner.positionX, peer.x);
    smooth(panner.positionY, peer.y);
    smooth(panner.positionZ, peer.z * zSign);
}

