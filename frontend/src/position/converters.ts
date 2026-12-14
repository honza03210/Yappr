/**
 * Heading vector of a Minecraft player looking at the given pitch/yaw (degrees)
 * @param pitch
 * @param yaw
 * @constructor
 */
export function GetMinecraftHeadingVector(pitch: number, yaw: number) {
    const pitchRad = pitch * Math.PI / 180;
    const yawRad = yaw * Math.PI / 180;

    const x = -Math.sin(yawRad) * Math.cos(pitchRad);
    const y = -Math.sin(pitchRad);
    const z = Math.cos(yawRad) * Math.cos(pitchRad);

    return {x, y, z};
}
