// The sampling frequencies an ADTS header can name, by index.
const sampleRates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

// Each AAC frame holds this many samples per channel.
const samplesPerFrame = 1024;

interface AacConfig {
  objectType: number;
  frequencyIndex: number;
  channels: number;
}

/**
 * Puts AAC audio in ADTS frames, as the phone records it, into an MP4 (.m4a) container, without re-encoding, for
 * services that do not accept raw AAC (ADR 0007). A last frame cut off part way, as when recording was interrupted,
 * is left out.
 */
export function adtsToMp4(adts: Uint8Array): Uint8Array<ArrayBuffer> {
  const { frames, config } = readFrames(adts);
  const rate = sampleRates[config.frequencyIndex]!;
  const duration = frames.length * samplesPerFrame;
  const ftyp = box('ftyp', ascii('M4A '), u32(0), ascii('M4A '), ascii('mp42'), ascii('isom'));
  const data = concat(frames);
  // The audio follows the index, whose size does not depend on where the audio starts.
  const moov = (dataOffset: number) => movie(config, rate, duration, frames, dataOffset);
  const index = moov(ftyp.length + moov(0).length + 8);
  return concat([ftyp, index, box('mdat', data)]);
}

function readFrames(bytes: Uint8Array): { frames: Uint8Array[]; config: AacConfig } {
  const frames: Uint8Array[] = [];
  let config: AacConfig | null = null;
  let offset = 0;
  while (offset + 7 <= bytes.length) {
    const b = (i: number) => bytes[offset + i]!;
    // A frame starts with 12 set bits and a zero layer; anything else is skipped until the next frame.
    if (b(0) !== 0xff || (b(1) & 0xf6) !== 0xf0) {
      offset++;
      continue;
    }
    const headerLength = b(1) & 0x01 ? 7 : 9;
    const frequencyIndex = (b(2) >> 2) & 0x0f;
    const length = ((b(3) & 0x03) << 11) | (b(4) << 3) | (b(5) >> 5);
    if (length <= headerLength || frequencyIndex >= sampleRates.length) {
      offset++;
      continue;
    }
    if (offset + length > bytes.length) break;
    if ((b(6) & 0x03) !== 0) throw new Error('The recording has AAC frames with more than one block, which cannot be put in MP4 here.');
    config ??= { objectType: (b(2) >> 6) + 1, frequencyIndex, channels: ((b(2) & 0x01) << 2) | (b(3) >> 6) };
    frames.push(bytes.subarray(offset + headerLength, offset + length));
    offset += length;
  }
  if (!config) throw new Error('The recording holds no AAC audio.');
  return { frames, config };
}

function movie(config: AacConfig, rate: number, duration: number, frames: Uint8Array[], dataOffset: number): Uint8Array<ArrayBuffer> {
  const matrix = concat([u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000)]);
  const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(rate), u32(duration), u32(0x00010000), u16(0x0100), zeros(10), matrix, zeros(24), u32(2));
  const tkhd = fullBox('tkhd', 0, 0x000003, u32(0), u32(0), u32(1), u32(0), u32(duration), zeros(8), u16(0), u16(0), u16(0x0100), u16(0), matrix, u32(0), u32(0));
  // Language "und": three letters, five bits each.
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(rate), u32(duration), u16(0x55c4), u16(0));
  const hdlr = fullBox('hdlr', 0, 0, u32(0), ascii('soun'), zeros(12), ascii('SoundHandler\0'));
  const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));

  const audioSpecificConfig = u16((config.objectType << 11) | (config.frequencyIndex << 7) | (config.channels << 3));
  const esds = fullBox(
    'esds', 0, 0,
    descriptor(0x03, u16(1), u8(0),
      descriptor(0x04, u8(0x40), u8(0x15), u24(0), u32(0), u32(0), descriptor(0x05, audioSpecificConfig)),
      descriptor(0x06, u8(0x02))),
  );
  const mp4a = box('mp4a', zeros(6), u16(1), zeros(8), u16(config.channels || 2), u16(16), u16(0), u16(0), u32(rate > 0xffff ? 0 : rate * 0x10000), esds);
  const sizes = new Uint8Array(frames.length * 4);
  const view = new DataView(sizes.buffer);
  frames.forEach((frame, i) => view.setUint32(i * 4, frame.length));
  const stbl = box(
    'stbl',
    fullBox('stsd', 0, 0, u32(1), mp4a),
    fullBox('stts', 0, 0, u32(1), u32(frames.length), u32(samplesPerFrame)),
    // Every frame in one chunk, which starts where the audio does.
    fullBox('stsc', 0, 0, u32(1), u32(1), u32(frames.length), u32(1)),
    fullBox('stsz', 0, 0, u32(0), u32(frames.length), sizes),
    fullBox('stco', 0, 0, u32(1), u32(dataOffset)),
  );
  const minf = box('minf', fullBox('smhd', 0, 0, u16(0), u16(0)), dinf, stbl);
  return box('moov', mvhd, box('trak', tkhd, box('mdia', mdhd, hdlr, minf)));
}

function box(type: string, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const body = concat(parts);
  return concat([u32(8 + body.length), ascii(type), body]);
}

function fullBox(type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  return box(type, u8(version), u24(flags), ...parts);
}

function descriptor(tag: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const body = concat(parts);
  if (body.length > 0x7f) throw new Error('Descriptor too long.');
  return concat([u8(tag), u8(body.length), body]);
}

// Takes an array rather than spread arguments: a long recording has more frames than a call can take arguments.
function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const zeros = (length: number) => new Uint8Array(length);
const u8 = (n: number) => Uint8Array.of(n);
const u16 = (n: number) => Uint8Array.of(n >>> 8, n & 0xff);
const u24 = (n: number) => Uint8Array.of((n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
const u32 = (n: number) => Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
