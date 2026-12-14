/**
 * Voice level helpers: the page shows voices as bar meters and an on-air tag, not waveforms
 */

/** Root mean square of the analyser's current waveform, 0 (silence) to about 1 (full scale) */
export function readLevel(analyser: AnalyserNode, buffer: Uint8Array<ArrayBuffer>): number {
    analyser.getByteTimeDomainData(buffer);
    let sum = 0;
    for (let i = 0; i < buffer.length; i++) {
        const v = (buffer[i] - 128) / 128;
        sum += v * v;
    }
    return Math.sqrt(sum / buffer.length);
}

/** Level above which someone counts as speaking */
export const SPEAKING_LEVEL = 0.02;
/** How long the on-air tag stays lit after the voice drops, so it doesn't flicker between words */
export const SPEAKING_HOLD_MS = 350;

/**
 * Drives the five-bar meter on the mic key from the local microphone.
 * @returns a function stopping the meter and releasing its audio nodes
 */
export function BindStreamAnimation(stream: MediaStream, audioCtx: AudioContext, meter: HTMLElement): () => void {
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    const buffer = new Uint8Array(analyser.fftSize);
    const bars = Array.from(meter.children) as HTMLElement[];
    let lit = -1;
    let frame = 0;

    function draw() {
        // voice sits around 0.02-0.2 RMS; spread that over the five bars
        const level = readLevel(analyser, buffer);
        const count = Math.min(bars.length, Math.round(Math.sqrt(Math.min(level / 0.25, 1)) * bars.length));
        if (count !== lit) {
            lit = count;
            bars.forEach((bar, i) => bar.classList.toggle("lit", i < count));
        }
        frame = requestAnimationFrame(draw);
    }

    frame = requestAnimationFrame(draw);
    return () => {
        cancelAnimationFrame(frame);
        source.disconnect();
        bars.forEach(bar => bar.classList.remove("lit"));
    };
}
