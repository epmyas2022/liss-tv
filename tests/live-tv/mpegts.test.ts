import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  inspectMpegTsCodecs,
  isInterlacedH264Sample,
  isMpegTsBytes,
} from "@/lib/live-tv/mpegts";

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

  it("detects interlaced H.264 (frame_mbs_only_flag=0) vs progressive H.264 (frame_mbs_only_flag=1)", () => {
    // Baseline profile (66), level 3.1 (31):
    // seq_parameter_set_id=0 (1), log2_max_frame_num_minus4=0 (1), pic_order_cnt_type=0 (1),
    // log2_max_pic_order_cnt_lsb_minus4=0 (1), max_num_ref_frames=0 (1), gaps=0 (0),
    // width=0 (1), height=0 (1), frame_mbs_only_flag=0 (interlaced) vs 1 (progressive)
    // Bits: 1111 1011 0... => 0xfb 0x00 (interlaced) vs 1111 1011 1... => 0xfb 0x80 (progressive)
    const interlaced = new Uint8Array([0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x1f, 0xfb, 0x00]);
    const progressive = new Uint8Array([0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x1f, 0xfb, 0x80]);

    assert.equal(isInterlacedH264Sample(interlaced), true);
    assert.equal(isInterlacedH264Sample(progressive), false);
  });
});
