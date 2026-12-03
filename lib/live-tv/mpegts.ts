const MPEG_TS_SYNC_BYTE = 0x47;
const MPEG_TS_PACKET_SIZE = 188;

export function isMpegTsBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) {
    return false;
  }

  if (bytes.byteLength >= MPEG_TS_PACKET_SIZE + 1) {
    const maxOffset = Math.min(bytes.byteLength - MPEG_TS_PACKET_SIZE - 1, MPEG_TS_PACKET_SIZE);
    for (let offset = 0; offset <= maxOffset; offset += 1) {
      if (
        bytes[offset] === MPEG_TS_SYNC_BYTE &&
        bytes[offset + MPEG_TS_PACKET_SIZE] === MPEG_TS_SYNC_BYTE
      ) {
        return true;
      }
    }
    return false;
  }

  return bytes[0] === MPEG_TS_SYNC_BYTE;
}
