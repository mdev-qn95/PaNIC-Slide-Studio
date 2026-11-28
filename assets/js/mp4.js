// Minimal MP4 muxer for the export: one H.264 track (WebCodecs 'avc' chunks + avcC) and an optional AAC-LC track.
// Layout: ftyp, mdat (samples interleaved by time), moov. One sample per chunk keeps the tables trivial.
// shortcut: assumes no B-frames (decode order = display order, so no ctts box); WebCodecs H.264 encoders emit none today.

function muxMP4({ width, height, fps, avcC, video, audio }) {
  // video: [{ data: Uint8Array, key: bool }] at a fixed 1/fps; audio: null | { rate, channels, packets: [Uint8Array] } (1024 samples each)
  const u8 = (...b) => new Uint8Array(b);
  const u16 = n => u8(n >>> 8 & 255, n & 255);
  const u32 = n => u8(n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255);
  const u64 = n => { const hi = Math.floor(n / 4294967296); return cat([u32(hi), u32(n - hi * 4294967296)]); };
  const str = s => new Uint8Array([...s].map(c => c.charCodeAt(0)));
  function cat(parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  const box = (type, ...parts) => { const body = cat(parts); return cat([u32(body.length + 8), str(type), body]); };
  const full = (type, version, flags, ...parts) => box(type, u8(version, flags >> 16 & 255, flags >> 8 & 255, flags & 255), ...parts);
  const zeros = n => new Uint8Array(n);
  const matrix = cat([u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000)]);

  const VT = 90000, vDelta = VT / fps; // 30 and 60 fps divide 90000 exactly
  const vDurS = video.length / fps, aDurS = audio ? audio.packets.length * 1024 / audio.rate : 0;
  const movieMs = Math.round(Math.max(vDurS, aDurS) * 1000);

  // interleave by presentation time so players never jump far through the file
  const samples = video.map((s, i) => ({ t: i / fps, data: s.data, track: 0 }));
  if (audio) audio.packets.forEach((d, i) => samples.push({ t: i * 1024 / audio.rate, data: d, track: 1 }));
  samples.sort((a, b) => a.t - b.t || a.track - b.track);

  const ftyp = box('ftyp', str('isom'), u32(512), str('isom'), str('iso2'), str('avc1'), str('mp41'));
  const mdatSize = samples.reduce((n, s) => n + s.data.length, 0) + 16;
  const mdatHead = cat([u32(1), str('mdat'), u64(mdatSize)]); // 64-bit size: long 4K files pass 4 GB
  let off = ftyp.length + 16;
  const offsets = [[], []];
  for (const s of samples) { offsets[s.track].push(off); off += s.data.length; }

  const stbl = (stsd, count, delta, sizes, offs, sync) => box('stbl', stsd,
    full('stts', 0, 0, u32(1), u32(count), u32(delta)),
    ...(sync ? [full('stss', 0, 0, u32(sync.length), ...sync.map(u32))] : []),
    full('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1)),
    full('stsz', 0, 0, u32(0), u32(count), ...sizes.map(u32)),
    full('co64', 0, 0, u32(count), ...offs.map(u64)));
  const dinf = box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1)));
  const trak = (id, timescale, dur, durMs, handler, mediaHeader, stblBox, tkhdTail) => box('trak',
    full('tkhd', 0, 3, u32(0), u32(0), u32(id), u32(0), u32(durMs), zeros(8), tkhdTail),
    box('mdia',
      full('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(dur), u16(0x55c4), u16(0)), // language 'und'
      full('hdlr', 0, 0, u32(0), str(handler), zeros(12), str(handler === 'vide' ? 'Video\0' : 'Sound\0')),
      box('minf', mediaHeader, dinf, stblBox)));

  const avc1 = box('avc1', zeros(6), u16(1), zeros(16), u16(width), u16(height), u32(0x480000), u32(0x480000), u32(0), u16(1),
    zeros(32), u16(0x18), u16(0xffff), box('avcC', avcC));
  const vTrak = trak(1, VT, video.length * vDelta, Math.round(vDurS * 1000), 'vide', full('vmhd', 0, 1, zeros(8)),
    stbl(full('stsd', 0, 0, u32(1), avc1), video.length, vDelta, video.map(s => s.data.length), offsets[0],
      video.flatMap((s, i) => s.key ? [i + 1] : [])),
    cat([u16(0), u16(0), u16(0), u16(0), matrix, u32(width << 16 >>> 0), u32(height << 16 >>> 0)]));

  let aTrak = new Uint8Array(0);
  if (audio) {
    const freqIdx = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000].indexOf(audio.rate);
    const asc = u16(2 << 11 | freqIdx << 7 | audio.channels << 3); // AudioSpecificConfig: AAC-LC
    const desc = (tag, ...parts) => { const b = cat(parts); return cat([u8(tag, b.length), b]); };
    const esds = full('esds', 0, 0, desc(3, u16(2), u8(0),
      desc(4, u8(0x40, 0x15), zeros(3), u32(0), u32(0), desc(5, asc)), desc(6, u8(2))));
    const mp4a = box('mp4a', zeros(6), u16(1), zeros(8), u16(audio.channels), u16(16), u32(0), u32(audio.rate * 65536 >>> 0), esds);
    aTrak = trak(2, audio.rate, audio.packets.length * 1024, Math.round(aDurS * 1000), 'soun', full('smhd', 0, 0, zeros(4)),
      stbl(full('stsd', 0, 0, u32(1), mp4a), audio.packets.length, 1024, audio.packets.map(d => d.length), offsets[1]),
      cat([u16(0), u16(1), u16(0x100), u16(0), matrix, u32(0), u32(0)]));
  }
  const moov = box('moov',
    full('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(movieMs), u32(0x10000), u16(0x100), zeros(10), matrix, zeros(24), u32(audio ? 3 : 2)),
    vTrak, aTrak);
  return new Blob([ftyp, mdatHead, ...samples.map(s => s.data), moov], { type: 'video/mp4' });
}
