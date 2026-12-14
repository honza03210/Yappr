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
/** How long someone still counts as speaking after the voice drops, so the indicator doesn't flicker between words */
export const SPEAKING_HOLD_MS = 350;
