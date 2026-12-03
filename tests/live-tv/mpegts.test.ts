import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { inspectMpegTsCodecs, isMpegTsBytes } from "@/lib/live-tv/mpegts";

function buildPatPacket(pmtPid: number): Uint8Array {
  const pkt = new Uint8Array(188).fill(0xff);
  pkt[0] = 0x47;
  pkt[1] = 0x40; // PUSI=1, PID=0
  pkt[2] = 0x00;
  pkt[3] = 0x10; // payload only
  pkt[4] = 0x00; // pointer field
  pkt[5] = 0x00; // table_id = PAT
  pkt[6] = 0xb0;
  pkt[7] = 13; // section_length (5 header + 4 prog + 4 crc)
  // program 1 -> pmtPid
  pkt[13] = 0x00;
  pkt[14] = 0x01;
  pkt[15] = 0xe0 | ((pmtPid >> 8) & 0x1f);
  pkt[16] = pmtPid & 0xff;
  return pkt;
}

function buildPmtPacket(pmtPid: number, streamTypes: number[]): Uint8Array {
  const pkt = new Uint8Array(188).fill(0xff);
  pkt[0] = 0x47;
  pkt[1] = 0x40 | ((pmtPid >> 8) & 0x1f);
  pkt[2] = pmtPid & 0xff;
  pkt[3] = 0x10;
  pkt[4] = 0x00; // pointer field
  pkt[5] = 0x02; // table_id = PMT
  const sectionLen = 9 + streamTypes.length * 5 + 4;
  pkt[6] = 0xb0 | ((sectionLen >> 8) & 0x0f);
  pkt[7] = sectionLen & 0xff;
  pkt[15] = 0xf0;
  pkt[16] = 0x00; // program_info_length = 0
  let pos = 17;
  for (let i = 0; i < streamTypes.length; i += 1) {
    pkt[pos] = streamTypes[i];
    pkt[pos + 1] = 0xe1;
    pkt[pos + 2] = 0x00 + i;
    pkt[pos + 3] = 0xf0;
    pkt[pos + 4] = 0x00;
    pos += 5;
  }
  return pkt;
}

describe("mpegts codec inspection", () => {
  it("detects incompatible MP2/AC-3 audio vs MSE-compatible H.264+AAC", () => {
    const pat = buildPatPacket(0x0414);
    const mp2Pmt = buildPmtPacket(0x0414, [0x1b, 0x03]);
    const mp2Stream = new Uint8Array(376);
    mp2Stream.set(pat, 0);
    mp2Stream.set(mp2Pmt, 188);

    assert.equal(isMpegTsBytes(mp2Stream), true);
    const mp2Info = inspectMpegTsCodecs(mp2Stream);
    assert.deepEqual(mp2Info.streamTypes, [0x1b, 0x03]);
    assert.equal(mp2Info.needsAudioTranscode, true);

    const aacPmt = buildPmtPacket(0x0414, [0x1b, 0x0f]);
    const aacStream = new Uint8Array(376);
    aacStream.set(pat, 0);
    aacStream.set(aacPmt, 188);

    const aacInfo = inspectMpegTsCodecs(aacStream);
    assert.deepEqual(aacInfo.streamTypes, [0x1b, 0x0f]);
    assert.equal(aacInfo.needsAudioTranscode, false);
  });
});
