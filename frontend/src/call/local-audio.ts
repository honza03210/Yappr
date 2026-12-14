import {Emitter} from "./emitter";

export type LocalAudioEvents = {
    /** the microphone is live (first time, or with a new track after switching voice processing) */
    started: (stream: MediaStream) => void;
    /** the microphone was released */
    stopped: () => void;
    /** the microphone stopped by itself (unplugged, taken by the system) */
    ended: () => void;
};

/**
 * The local side of the call: the AudioContext everything plays through, and the microphone
 */
export class LocalAudio extends Emitter<LocalAudioEvents> {
    private ctx: AudioContext | undefined;
    stream: MediaStream | undefined;
    muted = false;

    /**
     * The AudioContext, created on first use. Call it synchronously from the click that starts a join,
     * so the browser counts the click as permission to play sound.
     */
    get context(): AudioContext {
        return this.ctx ??= new AudioContext();
    }

    /** @throws the getUserMedia error when the microphone can't be used */
    async start(processing: boolean): Promise<void> {
        void this.context;
        this.use(await getMicrophone(processing));
    }

    /**
     * Gets a microphone track with voice processing switched on or off. The old stream keeps running
     * until the caller has swapped the new track into every connection and stops it.
     * @returns the new track and the stream it replaces
     */
    async switchProcessing(processing: boolean): Promise<{ track: MediaStreamTrack, old: MediaStream | undefined }> {
        const stream = await getMicrophone(processing);
        const old = this.stream;
        this.use(stream);
        return {track: stream.getAudioTracks()[0], old};
    }

    stop(): void {
        const stream = this.stream;
        this.stream = undefined;
        stream?.getTracks().forEach(track => track.stop());
        this.emit("stopped");
    }

    /** Muting keeps the track live, it just sends silence */
    setMuted(muted: boolean): void {
        this.muted = muted;
        this.stream?.getAudioTracks().forEach(track => track.enabled = !muted);
    }

    private use(stream: MediaStream) {
        this.stream = stream;
        stream.getAudioTracks().forEach(track => {
            track.enabled = !this.muted;
            track.addEventListener("ended", () => {
                if (this.stream === stream) this.emit("ended");
            });
        });
        this.emit("started", stream);
    }
}

function getMicrophone(processing: boolean): Promise<MediaStream> {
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
