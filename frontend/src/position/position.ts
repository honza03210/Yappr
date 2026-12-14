/**
 * Positions are kept in the game's own coordinates, which must form a right-handed frame with y up
 * (like WebAudio's). Minecraft's do: x east, y up, z south. The only thing that differs between games is
 * how a facing direction follows from pitch and yaw, so that is the one per-format conversion.
 */

export interface Vector {
    x: number;
    y: number;
    z: number;
}

/** A player's place in the game world */
export class Position {
    x: number = 0;
    y: number = 0;
    z: number = 0;
    /** unit vector the player looks along */
    heading: Vector = {x: 0, y: 0, z: 0};
    pitch: number = 90;
    yaw: number = 0;
    /** game format of the last message ("mc", ...), null until one arrives */
    PositionFormat: string | null = null;
    /** "x;y;z;pitch;yaw" rebuilt from the parsed numbers - what is relayed to peers and the game */
    RawPositions: string = "";
}

/**
 * Parses a number, anything not finite (NaN, Infinity, garbage) becomes 0 - non-finite values would
 * make the WebAudio panner throw on every update
 */
export function finiteOrZero(value: string | undefined): number {
    const n = parseFloat(value ?? "");
    return Number.isFinite(n) ? n : 0;
}

/** Direction a player looks in, from pitch and yaw in degrees, in the game's coordinates */
export function headingVector(format: string, pitch: number, yaw: number): Vector {
    const p = pitch * Math.PI / 180;
    const y = yaw * Math.PI / 180;
    if (format === "mc") {
        // Minecraft: yaw 0 faces south (+z), yaw 90 faces west (-x); positive pitch looks down
        return {x: -Math.sin(y) * Math.cos(p), y: -Math.sin(p), z: Math.cos(y) * Math.cos(p)};
    }
    return {x: Math.cos(p) * Math.sin(y), y: Math.sin(p), z: Math.cos(p) * Math.cos(y)};
}

/**
 * Reads a "x;y;z;pitch;yaw" message of the given format into the position. Every field is parsed as a
 * number, so nothing else can ride along when the position is relayed.
 * @param clampAngles keep pitch and yaw in range (for the local player, whose heading drives the listener)
 */
export function readPosition(position: Position, format: string, fields: string[], clampAngles = false) {
    const [x, y, z, rawPitch, rawYaw] = fields.slice(0, 5).map(finiteOrZero);
    position.PositionFormat = format;
    position.RawPositions = [x, y, z, rawPitch, rawYaw].join(";");
    position.x = x;
    position.y = y;
    position.z = z;
    position.pitch = clampAngles ? Math.max(Math.min(90, rawPitch), -90) : rawPitch;
    position.yaw = clampAngles ? Math.max(Math.min(360, rawYaw), -180) : rawYaw;
    position.heading = headingVector(format, position.pitch, position.yaw);
}
