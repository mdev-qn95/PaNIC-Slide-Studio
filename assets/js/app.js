// App state, UI wiring, media, playback and export.

const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const STORE_KEY = 'panic-slide:v1', THEME_KEY = 'panic-slide:theme';

let photos = [], plan = [], coverPhoto = null; // coverPhoto: { file } chosen as the opening image, else the first photo
let playing = false, elapsed = 0, dirty = true, last = performance.now(), playStart = 0, currentSlide = 0; // playStart: audio-clock time of video t = 0
const syncClock = () => { if (actx) playStart = actx.currentTime - elapsed; };

// Everything the viewer can change. Picking a theme (applyTheme) resets the look-related keys to its defaults.
const opts = {
  style: 'wedding', aspect: 'landscape', collage: true, dur: 5, fitMusic: true,
  frame: 'mix', filter: 'vivid', transitions: STYLES.wedding.transitions.slice(),
  particles: STYLES.wedding.particles.slice(), particleMode: 'continuous', density: 1,
  showCaptions: true, title: '', sub: '', end: '',
  sort: 'name',
};
const captions = {}; // per theme: [{ top, bottom, on, custom }]
const themeCaptions = key => captions[key] ??= STYLES[key].captions.map(([top, bottom]) => ({ top, bottom, on: true }));

// localStorage only remembers settings for this browser; photos and media never leave the machine.
function loadSaved() {
  try {
    const s = migrate(JSON.parse(localStorage.getItem(STORE_KEY)));
    if (!s?.opts || !STYLES[s.opts.style]) return false;
    useSaved(s);
    return true;
  } catch { return false; }
}
// Older saves: "Thôi nôi" (firstbday) is now part of "Sinh nhật"; timeline chapters and lyrics were removed.
function migrate(s) {
  if (!s?.opts) return s;
  if (s.opts.style === 'firstbday') s.opts.style = 'birthday';
  delete s.opts.milestones; delete s.opts.birthDate; delete s.opts.lyricMode; delete s.opts.lyricPos; // lyrics were removed
  const old = s.captions?.firstbday;
  if (old) {
    const base = s.captions.birthday || STYLES.birthday.captions.map(([top, bottom]) => ({ top, bottom, on: true }));
    const seen = new Set(base.map(c => (c.top + '|' + c.bottom).toLowerCase()));
    s.captions.birthday = base.concat(old.filter(c => !seen.has((c.top + '|' + c.bottom).toLowerCase())));
    delete s.captions.firstbday;
  }
  return s;
}
function useSaved(s) { // shared by localStorage restore and "Mở dự án"
  Object.assign(opts, s.opts); Object.assign(captions, s.captions);
  if (!Array.isArray(opts.particles)) // saved by the older single-choice dropdown
    opts.particles = opts.particles === 'off' ? [] : PARTICLES[opts.particles] ? [opts.particles] : STYLES[opts.style].particles.slice();
}

// ---------- Projects: every setting of one event in a .json file (photos and music stay as files) ----------
function exportProject() {
  const name = opts.title || STYLES[opts.style].label;
  const slug = name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: 'panic-slide', version: 1, name, opts, captions }, null, 2)], { type: 'application/json' }));
  a.download = `du-an-${opts.style}-${slug || 'slideshow'}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  toast(`Đã lưu ${a.download}. Lần sau bấm "Mở dự án" để dùng lại.`, 'ok', 6000);
}
async function importProject(file) {
  let s;
  try { s = migrate(JSON.parse(await file.text())); } catch {}
  if (s?.app !== 'panic-slide' || !STYLES[s.opts?.style]) return toast(`"${file.name}" không phải file dự án PaNIC Slide Studio.`, 'warn');
  pause(); useSaved(s);
  setAspect(opts.aspect); sortPhotos(); afterPhotosChanged(); syncUI(); loadDefaultMedia(); saveSoon();
  toast(`Đã mở dự án "${s.name || file.name}"`, 'ok');
}
let saveTimer;
const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { localStorage.setItem(STORE_KEY, JSON.stringify({ opts, captions })); } catch {} }, 300); };

// ---------- Toasts ----------
function toast(msg, kind = 'info', ms = 4200, action) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`; el.setAttribute('role', 'status'); el.textContent = msg;
  if (action) { const b = document.createElement('button'); b.type = 'button'; b.className = 'toast-action'; b.textContent = action.label; b.onclick = () => { action.run(); el.remove(); }; el.append(b); }
  $('#toasts').append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, ms);
}

// ---------- Plan & timing ----------
// Slide 0 is always the cover. With music, photos are repeated in a shuffled order until the slideshow is long
// enough to end exactly with the song (a whole number of plays) at a comfortable pace.
const MAX_SLIDE_FIT = 8; // seconds per regular slide we aim to stay under when fitting to music
function seeded(seed) { return () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296; }
function buildPlan() {
  const st = STYLES[opts.style], pat = opts.collage ? st.pattern : [1];
  const caps = opts.showCaptions ? themeCaptions(opts.style).filter(c => c.on && c.bottom.trim()) : [];
  plan = [];
  if (!photos.length) { clearCaps(); dirty = true; updateMeta(); renderTimeline(); return; }
  plan.push({ cover: true, photos: [coverPhoto ? 'cover' : 0], cap: null, look: 0 });
  const first = coverPhoto ? 0 : 1; // without a chosen cover the first photo is the cover
  let k = 0, c = 0, g = 0;
  const addRun = (order, repeat) => {
    for (let i = 0; i < order.length;) {
      const m = Math.min(pat[k++ % pat.length], order.length - i), cap = m > 1 && caps.length ? caps[c++ % caps.length] : null;
      plan.push({ photos: order.slice(i, i + m), cap: cap && [cap.top, cap.bottom], look: m > 1 ? g++ : plan.length, repeat });
      i += m;
    }
  };
  const all = photos.map((_, i) => i);
  addRun(all.slice(first), false);
  if (plan.length === 1 && photos.length === 1 && !coverPhoto) { /* a single photo: cover only */ }
  // repeat (shuffled, never starting with the photo that just played) until the pace is comfortable
  const rnd = seeded(photos.length * 131 + (coverPhoto ? 7 : 0)), limit = Math.max(MAX_SLIDE_FIT, opts.dur * 1.15);
  for (let guard = 0; musicDur && guard < 60 && times().D > (opts.fitMusic ? MAX_SLIDE_FIT : limit); guard++) {
    const order = all.slice();
    for (let i = order.length - 1; i > 0; i--) { const r = rnd() * (i + 1) | 0; [order[i], order[r]] = [order[r], order[i]]; }
    const lastShown = plan.at(-1).photos.at(-1);
    if (order.length > 1 && order[0] === lastShown) order.push(order.shift());
    addRun(order, true);
  }
  clearCaps(); dirty = true; updateMeta(); renderTimeline();
}
// Date taken: EXIF DateTimeOriginal (JPEG), else a date in the file name (IMG_20260302…), else the file's modified time.
function exifDate(v, t) {
  const le = v.getUint16(t) === 0x4949, u16 = o => v.getUint16(o, le), u32 = o => v.getUint32(o, le);
  const find = (ifd, tag) => { const n = u16(t + ifd); for (let i = 0; i < n; i++) { const e = t + ifd + 2 + i * 12; if (u16(e) === tag) return e; } return 0; };
  const str = e => { const n = u32(e + 4), o = n > 4 ? t + u32(e + 8) : e + 8; let s = ''; for (let i = 0; i < n - 1; i++) s += String.fromCharCode(v.getUint8(o + i)); return s; };
  const ifd0 = u32(t + 4), exif = find(ifd0, 0x8769), orig = exif && find(u32(exif + 8), 0x9003), plain = find(ifd0, 0x0132);
  const m = (orig ? str(orig) : plain ? str(plain) : '').match(/(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : 0;
}
async function photoDate(file) {
  try {
    const v = new DataView(await file.slice(0, 131072).arrayBuffer());
    if (v.getUint16(0) === 0xFFD8) for (let o = 2; o + 10 < v.byteLength;) {
      const marker = v.getUint16(o);
      if ((marker & 0xFF00) !== 0xFF00) break;
      if (marker === 0xFFE1 && v.getUint32(o + 4) === 0x45786966) { const d = exifDate(v, o + 10); if (d) return d; break; }
      o += 2 + v.getUint16(o + 2);
    }
  } catch {}
  const n = file.name.match(/(20\d\d)[-_.]?([01]\d)[-_.]?([0-3]\d)/);
  return n ? new Date(+n[1], n[2] - 1, +n[3], 12).getTime() : file.lastModified;
}
async function readDates(list) {
  let k = 0;
  const worker = async () => { while (k < list.length) { const p = list[k++]; p.date = await photoDate(p.file); } };
  await Promise.all(Array.from({ length: 6 }, worker));
}
const byDate = () => opts.sort === 'date';
const byName = (a, b) => a.file.name.localeCompare(b.file.name, undefined, { numeric: true });
function sortPhotos() { photos.sort(byDate() ? (a, b) => (a.date ?? 0) - (b.date ?? 0) || byName(a, b) : byName); }
// With music the video always lasts a whole number of plays of the song (see buildPlan for the repeats).
const INTRO_MAX = 13; // seconds: the opening slide plays about twice as long as the others, up to this
function times() {
  const w = plan.map(s => s.cover ? 2 : s.photos.length > 1 ? 1.6 : 1), rest = w.slice(1).reduce((a, b) => a + b, 0);
  let D = opts.dur, plays = 0;
  if (musicDur && w.length) {
    const sum = rest + w[0];
    // fit: the fewest plays that still give every slide at least 3 s; fixed: the number of plays closest to the chosen pace
    plays = opts.fitMusic ? Math.max(1, Math.ceil(sum * 3 / musicDur)) : Math.max(1, Math.round(sum * opts.dur / musicDur));
    D = musicDur * plays / sum;
  }
  // the cover plays about twice as long as a slide, up to INTRO_MAX; with music the other slides absorb the difference
  let intro = w.length > 1 ? Math.min(w[0] * D, INTRO_MAX) : (plays ? musicDur * plays : D * 2);
  if (plays && w.length > 1 && intro < w[0] * D) D = (musicDur * plays - intro) / rest;
  const durs = w.map((x, i) => i === 0 ? intro : x * D), starts = [];
  let total = 0;
  for (const d of durs) { starts.push(total); total += d; }
  return { D, durs, starts, total, plays, T: Math.min(1.4, D * .35) };
}
function checkTimes() { // self-check: with music the slideshow always ends on a whole play of the song
  const save = [plan, musicDur, opts.fitMusic, opts.dur];
  [musicDur, opts.dur] = [150, 5];
  for (const fit of [true, false]) for (const n of [1, 2, 7, 40, 101]) {
    opts.fitMusic = fit; plan = [{ cover: true, photos: [0] }, ...Array.from({ length: n - 1 }, () => ({ photos: [0] }))];
    const a = times(), sum = a.durs.reduce((x, y) => x + y, 0);
    console.assert(a.plays >= 1 && Number.isInteger(a.plays) && Math.abs(a.total - 150 * a.plays) < 1e-6 && Math.abs(sum - a.total) < 1e-6
      && (n < 2 || a.durs[0] <= INTRO_MAX + 1e-6), 'times', fit, n, a);
  }
  [plan, musicDur, opts.fitMusic, opts.dur] = save;
}
function updateMeta() {
  const tm = times(), mb = photos.reduce((n, p) => n + p.file.size, 0) / 1048576;
  $('#projMeta').textContent = photos.length ? `${photos.length} ảnh · ${plan.length} slide · ${fmt(tm.total)}` : 'Chưa có ảnh';
  $('#statPhotos').textContent = photos.length; $('#statSlides').textContent = plan.length;
  $('#statSize').textContent = mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : Math.round(mb) + ' MB';
  $('#photoStats').hidden = $('#photoActions').hidden = !photos.length;
  const reps = plan.filter(s => s.repeat).length;
  const loop = musicDur && photos.length ? (tm.plays > 1 ? ` · nhạc phát ${tm.plays} lần` : '') + (reps ? ` · lặp lại ${reps} slide` : '') : '';
  $('#durOut').textContent = tm.D.toFixed(1) + ' giây' + (musicDur && opts.fitMusic ? ' · theo nhạc' : '') + loop;
  $('#densityOut').textContent = Math.round(opts.density * 100) + '%';
  $('#durRow').classList.toggle('muted', !!(musicDur && opts.fitMusic));
}

// ---------- Theme & options ----------
function applyTheme(key) {
  const st = STYLES[key], keys = ['title', 'sub', 'end'], prevStyle = opts.style;
  const sample = v => !v || OLD_SAMPLES.includes(v) || Object.values(STYLES).some(s => s.defaults && keys.some(k => s.defaults[k] === v));
  const typed = Object.fromEntries(keys.map(k => [k, opts[k]])), hadOwn = keys.some(k => !sample(opts[k]));
  for (const k of keys) opts[k] = st.defaults[k];
  if (hadOwn && key !== prevStyle && arguments[1] !== 'silent') {
    setTimeout(() => toast(`Chữ mở đầu và kết thúc đã đổi theo chủ đề ${st.label}.`, 'info', 7000, {label: 'Giữ chữ cũ', run: () => {
      Object.assign(opts, typed); resetTitleCache(); buildPlan(); syncUI(); saveSoon(); }}), 0);
  }
  Object.assign(opts, { style: key, frame: st.frame, filter: st.filter, transitions: st.transitions.slice(),
    particles: st.particles.slice(), particleMode: st.particleMode });
  sortPhotos(); evict(Infinity, -1);
  resetParticles(); resetTitleCache(); buildPlan(); syncUI(); loadDefaultMedia(); saveSoon();
}
function setOpt(key, v) {
  if (key === 'style') return applyTheme(v);
  opts[key] = v;
  if (key === 'aspect') { setAspect(v); buildPlan(); }
  if (key === 'dur' || key === 'fitMusic') buildPlan();
  if (key === 'collage' || key === 'showCaptions') { buildPlan(); renderCaptions(); }
  if (key === 'title') resetTitleCache();
  if (key === 'particles' || key === 'particleMode') lastBurst = null;
  if (key === 'sort') { sortPhotos(); afterPhotosChanged(); }
  dirty = true; updateMeta(); saveSoon();
}
function readValue(el) { return el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value; }
function syncUI() {
  for (const el of $$('[data-opt]')) {
    const v = opts[el.dataset.opt];
    if (el.type === 'checkbox') el.checked = !!v;
    else if (el.type === 'radio') el.checked = el.value === String(v);
    else el.value = v;
  }
  // empty title fields hint at the theme's own sample text
  const sample = STYLES[opts.style].defaults;
  for (const k of ['title', 'sub', 'end']) { const el = $(`[data-opt="${k}"]`); if (el) el.placeholder = 'VD: ' + sample[k]; }
  renderCaptions(); renderTransitions(); renderParticles(); renderSongs(); updateMeta();
}

// ---------- Photos ----------
const isImage = f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|avif|bmp|heic)$/i.test(f.name);
const isAudio = f => f.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|ogg|flac)$/i.test(f.name);
function addFiles(list) {
  const files = [...list], imgs = files.filter(isImage), auds = files.filter(isAudio);
  if (auds.length) addSongs(auds);
  const proj = files.find(f => /\.json$/i.test(f.name));
  if (proj) importProject(proj);
  if (imgs.length) {
    const added = imgs.map(file => ({ file }));
    photos = photos.concat(added); sortPhotos();
    afterPhotosChanged();
    toast(`Đã thêm ${imgs.length} ảnh`);
    readDates(added).then(() => { if (byDate()) { sortPhotos(); afterPhotosChanged(); } });
  }
}
// Photos are not previewed in the sidebar: decoding hundreds of thumbnails made the page lag.
function afterPhotosChanged() {
  evict(Infinity, -1); buildPlan();
  elapsed = Math.min(elapsed, times().total);
  $('#empty').hidden = photos.length > 0;
  renderCover();
}
function clearPhotos() { pause(); photos.forEach(dropThumb); photos = []; elapsed = 0; afterPhotosChanged(); }

// ---------- Cover: the opening image ----------
let coverURL = null;
function setCover(file) {
  coverPhoto = file ? { file } : null;
  if (coverURL) URL.revokeObjectURL(coverURL);
  coverURL = file ? URL.createObjectURL(file) : null;
  evict(Infinity, -1); buildPlan(); renderCover();
  if (file) toast('Đã đặt ảnh bìa cho slide mở đầu.', 'ok');
}
function renderCover() {
  const f = coverPhoto?.file || photos[0]?.file;
  if (f && !coverPhoto && (!renderCover.u || renderCover.f !== f)) { if (renderCover.u) URL.revokeObjectURL(renderCover.u); renderCover.u = URL.createObjectURL(f); renderCover.f = f; }
  const src = coverPhoto ? coverURL : f ? renderCover.u : '';
  $('#coverImg').hidden = !src; if (src) $('#coverImg').src = src;
  $('#coverEmpty').hidden = !!src;
  $('#coverName').textContent = coverPhoto ? coverPhoto.file.name : f ? 'Ảnh đầu tiên (tự chọn)' : 'Chưa có ảnh';
  $('#coverMeta').textContent = coverPhoto ? 'Ảnh bìa bạn chọn' : f ? 'Chọn một ảnh đẹp nhất để làm bìa' : 'Thêm ảnh hoặc chọn một ảnh bìa riêng';
  $('#coverReset').hidden = !coverPhoto;
}

// ---------- Music: a playlist played back to back with short crossfades (the theme's default song lives in media/<theme>/) ----------
// Songs are decoded once into AudioBuffers and scheduled on the AudioContext clock, so the preview, the real-time
// fallback recorder and the HQ export (an OfflineAudioContext with the same schedule) all sound the same.
// One "pass" of the playlist lasts musicDur seconds; a longer video repeats the pass, and times() fits whole passes.
let songs = [], musicDur = 0, actx, gain, audioDest, voices = [], mediaToken = 0, fileWarned = false; // songs: [{ name, source, buf }]
const XFADE = 1.5; // seconds each song overlaps the next
function audioCtx() {
  if (!actx) {
    actx = new AudioContext();
    gain = actx.createGain(); audioDest = actx.createMediaStreamDestination(); // gain = master volume, faded at the end
    gain.connect(actx.destination); gain.connect(audioDest);
  }
  return actx;
}
function songLayout(list = songs) { // where each song starts inside a pass; every song overlaps the next one (and the next pass) by X
  const X = list.length ? Math.min(XFADE, ...list.map(s => s.buf.duration / 4)) : 0;
  let t = 0;
  const starts = list.map(s => { const a = t; t += s.buf.duration - X; return a; });
  return { starts, pass: t, X };
}
// Plays every song that sounds between video times `from` and `total` into `dest`; video time `from` = context time `at`.
function scheduleSongs(ctx, dest, from, total, at) {
  const { starts, pass, X } = songLayout(), out = [];
  if (!pass) return out;
  for (let k = Math.floor(from / pass); k * pass < total - 1e-3; k++) songs.forEach((s, i) => {
    const s0 = k * pass + starts[i], s1 = s0 + s.buf.duration, a = Math.max(from, s0);
    if (s1 <= from || s0 >= total - 1e-3) return;
    const fadeIn = k > 0 || i > 0, env = x => clamp(Math.min(fadeIn ? (x - s0) / X : 1, (s1 - x) / X));
    const src = ctx.createBufferSource(), g = ctx.createGain(), when = x => at + x - from;
    src.buffer = s.buf; src.connect(g); g.connect(dest);
    g.gain.setValueAtTime(env(a), when(a));
    for (const x of [s0 + X, s1 - X, s1]) if (x > a) g.gain.linearRampToValueAtTime(env(x), when(x));
    src.start(when(a), a - s0);
    out.push(src);
  });
  return out;
}
{ // self-check: two songs and a loop overlap by exactly one crossfade each
  const fake = d => ({ buf: { duration: d } }), L = songLayout([fake(100), fake(60)]);
  console.assert(L.X === 1.5 && L.starts[1] === 98.5 && L.pass === 157, 'songLayout', L);
}
function stopVoices() { for (const v of voices) try { v.stop(); } catch {} voices = []; }
function startVoices() { // (re)start the music from `elapsed`, in step with the clock that drives playback
  stopVoices();
  if (playing && actx) voices = scheduleSongs(actx, gain, elapsed, times().total, actx.currentTime);
}
function setSongs(list) {
  pause(); songs = list; musicDur = songLayout().pass;
  buildPlan(); elapsed = Math.min(elapsed, times().total); dirty = true; renderSongs(); updateMeta();
}
async function decodeSong(blob) { return audioCtx().decodeAudioData(await blob.arrayBuffer()); }
async function addSongs(files) {
  const added = [];
  for (const f of files) {
    try { added.push({ name: f.name, source: 'user', buf: await decodeSong(f) }); }
    catch { toast(`Không đọc được bài "${f.name}"`, 'warn'); }
  }
  if (!added.length) return;
  // the theme's default song makes way for your own music; your own songs are added to the end of the list
  setSongs(songs.filter(s => s.source === 'user').concat(added));
  toast(added.length > 1 ? `Đã thêm ${added.length} bài nhạc` : `Đã thêm "${added[0].name}"`, 'ok');
}
function warnFileProtocol() {
  if (location.protocol !== 'file:' || fileWarned) return;
  fileWarned = true;
  toast('Trang đang mở trực tiếp từ ổ đĩa nên không tự nạp được nhạc mặc định. Hãy mở qua web server (xem README).', 'warn', 9000);
}
async function loadDefaultMedia(force) { // your own playlist stays when the theme changes
  const m = STYLES[opts.style].media, token = ++mediaToken;
  if (!force && songs.some(s => s.source === 'user')) return renderSongs();
  if (!m.music) return setSongs([]);
  renderSongs(true);
  try {
    const r = await fetch(m.music);
    if (!r.ok) throw new Error(r.status);
    const buf = await decodeSong(await r.blob());
    if (token === mediaToken) setSongs([{ name: m.title || m.music.split('/').pop(), source: 'default', buf }]);
  } catch { if (token === mediaToken) { setSongs([]); warnFileProtocol(); } }
}
function renderSongs(loading) {
  const m = STYLES[opts.style].media, X = songLayout().X;
  $('#songList').innerHTML = songs.map((s, i) => `<li class="song">
    <span class="song-n">${i + 1}</span>
    <div class="media-text"><b>${esc(s.name)}</b><small>${fmt(s.buf.duration)} · ${s.source === 'default' ? 'Mặc định của chủ đề' : 'Bạn tải lên'}</small></div>
    <div class="song-acts">
      <button class="icon-btn sm" data-song-up="${i}" aria-label="Chuyển lên" ${i ? '' : 'disabled'}><svg class="ico"><use href="#i-up"/></svg></button>
      <button class="icon-btn sm" data-song-down="${i}" aria-label="Chuyển xuống" ${i < songs.length - 1 ? '' : 'disabled'}><svg class="ico"><use href="#i-down"/></svg></button>
      <button class="icon-btn sm" data-song-del="${i}" aria-label="Bỏ bài này"><svg class="ico"><use href="#i-x"/></svg></button>
    </div></li>`).join('');
  $('#musicMeta').textContent = songs.length ? `${songs.length} bài · ${fmt(musicDur + X)}`
    : loading ? 'Đang tải nhạc mặc định…' : m.music ? (location.protocol === 'file:' ? 'Cần mở qua web server để nạp nhạc mặc định' : 'Chưa có nhạc') : 'Chủ đề này chưa có nhạc mặc định';
  $('#musicReset').hidden = !(m.music && songs.some(s => s.source === 'user'));
  $('#musicClear').hidden = !songs.length;
  $('#fitRow').hidden = !songs.length;
}
$('#songList').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  const list = songs.slice(), i = +(b.dataset.songUp ?? b.dataset.songDown ?? b.dataset.songDel);
  if (b.dataset.songDel !== undefined) list.splice(i, 1);
  else { const j = b.dataset.songUp !== undefined ? i - 1 : i + 1; [list[i], list[j]] = [list[j], list[i]]; }
  setSongs(list);
};

// ---------- Timeline dock: a time ruler, one clip per slide (width = its duration), the music track and a playhead ----------
// Click a clip to jump there (paused, ready to edit); click or drag on the ruler to scrub.
// Thumbnails are made one at a time and only for clips scrolled into view: decoding hundreds at once made the page lag.
const tlScroll = $('#tlScroll'), tlContent = $('#tlContent'), tl = $('#timeline'), tlRuler = $('#tlRuler'), tlAudio = $('#tlAudio'), tlHead = $('#tlHead');
const tlZoom = $('#tlZoom'), thumbQ = [];
let thumbBusy = false, tlShown = -1, pps = 20, tlZoomTouched = false; // pps = timeline pixels per second
function thumbOf(p) { return p.thumb ??= new Promise(res => { thumbQ.push([p, res]); pumpThumbs(); }); }
async function pumpThumbs() {
  if (thumbBusy) return;
  thumbBusy = true;
  while (thumbQ.length) {
    const [p, res] = thumbQ.shift();
    try {
      const b = await createImageBitmap(p.file, { resizeHeight: 120, resizeQuality: 'medium' }), c = document.createElement('canvas');
      [c.width, c.height] = [b.width, b.height]; c.getContext('2d').drawImage(b, 0, 0); b.close();
      res(await new Promise(r => c.toBlob(bl => r(bl ? URL.createObjectURL(bl) : ''), 'image/jpeg', .8)));
    } catch { res(''); }
  }
  thumbBusy = false;
}
function dropThumb(p) { p?.thumb?.then(u => u && URL.revokeObjectURL(u)); if (p) delete p.thumb; }
const tlSeen = new IntersectionObserver(es => es.forEach(e => {
  if (!e.isIntersecting) return;
  tlSeen.unobserve(e.target);
  for (const img of e.target.querySelectorAll('img')) {
    const p = photoAt(img.dataset.pid === 'cover' ? 'cover' : +img.dataset.pid);
    if (p) thumbOf(p).then(u => { if (u) img.src = u; });
  }
}), { root: tlScroll, rootMargin: '0px 400px' });
// zoom 0..100 = whole video fits the dock .. 32x closer; until the viewer touches it, aim for ~110 px per regular slide
const fitPps = total => Math.max(.5, (tlScroll.clientWidth - 32) / Math.max(1, total));
function renderTimeline() {
  tlSeen.disconnect();
  const tm = times(), fit = fitPps(tm.total);
  if (!tlZoomTouched) tlZoom.value = clamp(20 * Math.log2(110 / (tm.D * fit)), 0, 100);
  pps = fit * 2 ** (tlZoom.value / 20);
  tlContent.style.width = tm.total * pps + 32 + 'px';
  $('#tlEmpty').hidden = plan.length > 0;
  tl.innerHTML = plan.map((s, i) => `<button class="tl-item" data-si="${i}" style="left:${tm.starts[i] * pps}px;width:${Math.max(6, tm.durs[i] * pps - 3)}px" title="Slide ${i + 1} · ${tm.durs[i].toFixed(1)} giây" aria-label="Đến slide ${i + 1}">
    <span class="tl-ph">${s.photos.map(j => `<img alt="" data-pid="${j}">`).join('')}</span><small>${s.cover ? 'Bìa' : i + 1}</small></button>`).join('');
  tl.querySelectorAll('.tl-item').forEach(el => tlSeen.observe(el));
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300].find(x => x * pps >= 70) || 600;
  tlRuler.style.setProperty('--minor', step * pps / 5 + 'px');
  let r = '';
  for (let t = 0; t <= tm.total + 1e-6 && plan.length; t += step) r += `<span style="left:${t * pps}px">${fmt(t)}</span>`;
  tlRuler.innerHTML = r;
  const L = songLayout(); let a = ''; // every song of every pass, overlapping by the crossfade
  for (let k = 0; L.pass && plan.length && k * L.pass < tm.total - 1e-3; k++) songs.forEach((sg, i) => {
    const t0 = k * L.pass + L.starts[i], w = Math.min(sg.buf.duration, tm.total - t0) * pps;
    if (w > 1) a += `<div class="tl-aclip${i % 2 ? ' alt' : ''}" style="left:${t0 * pps}px;width:${Math.max(4, w - 2)}px" title="${esc(sg.name)}">
      <svg class="ico"><use href="#i-music"/></svg><span>${esc(sg.name)}</span></div>`;
  });
  tlAudio.innerHTML = a;
  tlShown = -1; markTimeline(); placeHead();
}
function markTimeline() { // highlight the clip on screen
  if (tlShown === currentSlide) return;
  tl.querySelector('.is-on')?.classList.remove('is-on');
  tl.children[currentSlide]?.classList.add('is-on');
  tlShown = currentSlide;
}
function placeHead() { // move the playhead and keep it in view
  const x = elapsed * pps;
  tlHead.style.transform = `translateX(${x}px)`;
  if (x < tlScroll.scrollLeft + 16 || x > tlScroll.scrollLeft + tlScroll.clientWidth - 48) tlScroll.scrollLeft = x - (playing ? 48 : tlScroll.clientWidth / 3);
}
function gotoSlide(si) { // land after the entrance animation, before the next transition
  const tm = times();
  pause(); seek(tm.starts[si] + clamp(2.5 - tm.T, 0, Math.max(0, tm.durs[si] - tm.T - .05)));
}
const tAt = e => (e.clientX - tlContent.getBoundingClientRect().left) / pps;
tl.onclick = e => { const it = e.target.closest('.tl-item'); if (it && !busy()) gotoSlide(+it.dataset.si); };
tlRuler.onpointerdown = e => { if (busy() || !plan.length) return; tlRuler.setPointerCapture(e.pointerId); seek(tAt(e)); };
tlRuler.onpointermove = e => { if (tlRuler.hasPointerCapture(e.pointerId)) seek(tAt(e)); };
tlAudio.onclick = e => { if (!busy() && plan.length) seek(tAt(e)); };
tlZoom.oninput = () => { tlZoomTouched = true; const t = elapsed; renderTimeline(); tlScroll.scrollLeft = t * pps - tlScroll.clientWidth / 2; };
tlScroll.addEventListener('wheel', e => { // ctrl + wheel zooms like other editors; plain vertical wheel scrolls sideways
  if (e.ctrlKey) { e.preventDefault(); tlZoom.value = clamp(+tlZoom.value - Math.sign(e.deltaY) * 6, 0, 100); tlZoom.oninput(); }
  else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); tlScroll.scrollLeft += e.deltaY; }
}, { passive: false });
let tlResize = 0;
new ResizeObserver(() => { cancelAnimationFrame(tlResize); tlResize = requestAnimationFrame(renderTimeline); }).observe(tlScroll);

// ---------- Photo editing on the stage: while paused, click a photo, drag to pan, wheel/slider to zoom ----------
// photo.adj = { z: zoom >= 1, x, y: pan in -1..1 } is read by photoLayer() in the renderer (the shader's uZoom/uPan).
const scr = $('#screen'), selBox = $('#photoSel'), selBar = $('#photoBar'), selZoom = $('#selZoom');
const PE_MAX_ZOOM = 3;
let sel = null, drag = null; // sel = { si, j }: photo j of slide si
const canEdit = () => !playing && !busy() && plan.length > 0 && !scr.classList.contains('is-fs') && !fsElement();
function toCanvas(e) { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height]; }
function hitAt(x, y) { // topmost photo of the slide on screen under canvas point (x, y), undoing each frame's tilt and scale
  const hs = hits[currentSlide] || [];
  for (let j = Math.min(hs.length, plan[currentSlide]?.photos.length ?? 0) - 1; j >= 0; j--) {
    const h = hs[j]; if (!h) continue;
    const dx = x - h.cx, dy = y - h.cy, c = Math.cos(h.rot), s = Math.sin(h.rot);
    if (Math.abs((c * dx + s * dy) / h.scale) <= h.w / 2 && Math.abs((-s * dx + c * dy) / h.scale) <= h.h / 2) return j;
  }
  return -1;
}
const selPhoto = () => sel && photoAt(plan[sel.si]?.photos[sel.j]);
function adjOf(h, p) { // start from what is on screen now, so the first drag doesn't jump
  return p.adj || { z: clamp(h.zoom / (1 + .04 * h.kk), 1, PE_MAX_ZOOM), x: clamp(h.pan[0], -1, 1), y: clamp(h.pan[1], -1, 1) };
}
function setAdj(v) {
  const p = selPhoto(), a = { ...adjOf(hits[sel.si][sel.j], p), ...v };
  p.adj = { z: clamp(a.z, 1, PE_MAX_ZOOM), x: clamp(a.x, -1, 1), y: clamp(a.y, -1, 1) };
  selZoom.value = p.adj.z; dirty = true;
}
function select(j) {
  sel = j < 0 ? null : { si: currentSlide, j };
  if (sel) selZoom.value = adjOf(hits[sel.si][j], selPhoto()).z;
  updateSel();
}
function updateSel() { // runs after every rendered frame
  if (sel && (sel.si !== currentSlide || !canEdit() || !hits[sel.si]?.[sel.j] || !selPhoto())) sel = null;
  scr.classList.toggle('editable', canEdit());
  scr.classList.toggle('has-sel', !!sel);
  selBox.hidden = selBar.hidden = !sel;
  if (!sel) return;
  const h = hits[sel.si][sel.j], w = h.w * h.scale, hh = h.h * h.scale;
  Object.assign(selBox.style, { left: (h.cx - w / 2) / W * 100 + '%', top: (h.cy - hh / 2) / H * 100 + '%',
    width: w / W * 100 + '%', height: hh / H * 100 + '%', transform: `rotate(${h.rot}rad)` });
  $('#selReset').disabled = !selPhoto().adj;
}
canvas.addEventListener('pointerdown', e => {
  if (!canEdit()) return;
  const [x, y] = toCanvas(e), j = hitAt(x, y);
  select(j);
  if (j < 0) return;
  canvas.setPointerCapture(e.pointerId); drag = { x, y };
});
canvas.addEventListener('pointermove', e => {
  if (!drag || !sel) return;
  const [x, y] = toCanvas(e), h = hits[sel.si][sel.j], a = adjOf(h, selPhoto());
  const bw = h.w - 2 * h.border, bh = h.h - 2 * h.border, sc = Math.max(bw / h.iw, bh / h.ih) * h.zoom;
  const ox = (h.iw * sc - bw) * h.scale, oy = (h.ih * sc - bh) * h.scale; // how far the photo can slide, in canvas px
  setAdj({ x: ox > 0 ? a.x - (x - drag.x) * 2 / ox : a.x, y: oy > 0 ? a.y - (y - drag.y) * 2 / oy : a.y });
  drag = { x, y };
});
canvas.addEventListener('pointerup', () => { drag = null; });
canvas.addEventListener('pointercancel', () => { drag = null; });
canvas.addEventListener('wheel', e => {
  if (!canEdit()) return;
  if (!sel) { const j = hitAt(...toCanvas(e)); if (j < 0) return; select(j); }
  e.preventDefault();
  setAdj({ z: adjOf(hits[sel.si][sel.j], selPhoto()).z * Math.exp(-e.deltaY * .0015) });
}, { passive: false });
selZoom.oninput = () => sel && setAdj({ z: +selZoom.value });
$('#selReset').onclick = () => { const p = selPhoto(); if (p) { delete p.adj; dirty = true; } };
$('#selDone').onclick = () => select(-1);
$('#selSwap').onclick = () => sel && $('#replaceInput').click();
function replacePhoto(pid, file) {
  if (pid === 'cover') { dropThumb(coverPhoto); setCover(file); }
  else { // keep the old name and date so sorting leaves the photo on the same slide
    const p = photos[pid];
    dropThumb(p);
    p.file = new File([file], p.file.name, { type: file.type, lastModified: p.file.lastModified });
    delete p.adj; evict(Infinity, -1); renderCover(); renderTimeline();
  }
  dirty = true;
}
$('#replaceInput').onchange = e => { const f = e.target.files[0]; if (f && isImage(f) && sel) replacePhoto(plan[sel.si].photos[sel.j], f); e.target.value = ''; };
addEventListener('keydown', e => { if (e.key === 'Escape' && sel && !e.target.matches('input, select, textarea')) select(-1); });

// ---------- Captions & transitions lists ----------
function renderCaptions() {
  const list = themeCaptions(opts.style);
  $('#capList').innerHTML = list.map((c, i) => `<li class="cap-item">
    <label class="switch sm"><input type="checkbox" data-cap="${i}" ${c.on ? 'checked' : ''} aria-label="Dùng câu ${esc(c.bottom)}"><span></span></label>
    <div class="cap-text">${c.top ? `<small>${esc(c.top)}</small>` : ''}<b>${esc(c.bottom)}</b></div>
    ${c.custom ? `<button class="icon-btn sm" data-capdel="${i}" aria-label="Xoá câu"><svg class="ico"><use href="#i-trash"/></svg></button>` : ''}</li>`).join('');
  $('#capCard').classList.toggle('is-off', !opts.showCaptions);
}
const chip = (value, name, on) => `<label class="chip"><input type="checkbox" value="${value}" ${on ? 'checked' : ''}><span>${name}</span></label>`;
const TR_PRESETS = {
  theme: () => STYLES[opts.style].transitions, calm: () => TRANSITIONS.filter(t => t.calm).map(t => t.id),
  fun: () => TRANSITIONS.filter(t => !t.calm).map(t => t.id), all: () => TRANSITIONS.map(t => t.id),
};
const PT_PRESETS = { theme: () => STYLES[opts.style].particles, all: () => Object.keys(PARTICLES), none: () => [] };
const sameSet = (a, b) => { const A = new Set(a), B = new Set(b); return A.size === B.size && [...A].every(x => B.has(x)); };
// A preset badge lights up whenever the current selection is exactly its set.
function markPresets() {
  for (const b of $$('[data-trpreset]')) { const on = sameSet(opts.transitions, TR_PRESETS[b.dataset.trpreset]()); b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on); }
  for (const b of $$('[data-ppreset]')) { const on = sameSet(opts.particles, PT_PRESETS[b.dataset.ppreset]()); b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on); }
}
function renderTransitions() {
  $('#trList').innerHTML = TRANSITIONS.map(t => chip(t.id, t.name, opts.transitions.includes(t.id))).join('');
  markPresets();
}
function renderParticles() {
  $('#ptList').innerHTML = Object.entries(PARTICLES).map(([k, n]) => chip(k, n, opts.particles.includes(k))).join('');
  $('#ptOff').hidden = opts.particles.length > 0;
  markPresets();
}

// ---------- Playback ----------
function play() {
  if (!photos.length) return toast('Hãy thêm ảnh trước.', 'warn');
  audioCtx().resume();
  if (elapsed >= times().total) restart();
  playing = true; syncClock(); gain.gain.value = 1; startVoices();
  $('#playIco').setAttribute('href', '#i-pause'); $('#playBtn').setAttribute('aria-label', 'Tạm dừng');
}
function pause() {
  playing = false; stopVoices(); dirty = true;
  $('#playIco').setAttribute('href', '#i-play'); $('#playBtn').setAttribute('aria-label', 'Phát');
}
function restart() { elapsed = 0; syncClock(); resetParticles(); if (gain) gain.gain.value = 1; startVoices(); dirty = true; }
function seek(t) {
  elapsed = clamp(t, 0, times().total); syncClock(); lastBurst = null;
  if (playing) startVoices();
  dirty = true;
}
function onEnded() { pause(); if (recorder) recorder.stop(); }

function frame(now) {
  const dt = Math.min(.1, (now - last) / 1000); last = now;
  const tm = times();
  if (playing) {
    elapsed = Math.max(0, actx.currentTime - playStart); // the audio clock: picture and music can never drift apart
    gain.gain.value = clamp((tm.total - elapsed) / 1.5);
    if (elapsed >= tm.total) { elapsed = tm.total; onEnded(); }
  }
  if ((playing || dirty) && !hq) { // the HQ export drives the renderer itself
    dirty = false;
    currentSlide = renderFrame(elapsed, playing ? dt : 0, tm) ?? 0;
    $('#timeNow').textContent = fmt(elapsed); $('#timeTotal').textContent = fmt(tm.total);
    $('#slideInd').textContent = plan.length ? `Slide ${currentSlide + 1}/${plan.length}` : '';
    markTimeline(); placeHead(); updateSel();
  }
  requestAnimationFrame(frame);
}

// ---------- High-quality export: every frame rendered offline, encoded with WebCodecs, muxed to MP4 ----------
// Nothing is dropped however slow the machine, and 4K works: the renderer draws at S = 2 px per layout px.
// shortcut: the whole file is held in memory (~bitrate x length, ~1 GB for 4 min of 4K30); stream to disk via
// showSaveFilePicker if long 4K exports start running out of memory.
let hq = null; // { cancel } while exporting
const busy = () => !!(recorder || hq);
const MBPS = { 1080: { 30: 20, 60: 30 }, 2160: { 30: 45, 60: 70 } };
const AUDIO_RATE = 48000;
const exportDlg = $('#exportDlg');
const avcCodec = (w, h, fps) => { const r = w * h * fps; // High profile, the lowest level that fits
  return r > 3840 * 2160 * 30 ? 'avc1.640034' : r > 1920 * 1080 * 60 ? 'avc1.640033' : r > 1920 * 1080 * 30 ? 'avc1.64002a' : 'avc1.640028'; };
const yieldUI = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }); // not throttled in background tabs
const exportChoice = () => ({ res: +$('input[name=xres]:checked').value, fps: +$('input[name=xfps]:checked').value });
function showExportInfo() {
  const { res, fps } = exportChoice(), tm = times(), mb = MBPS[res][fps] * tm.total / 8 + (songs.length ? .024 * tm.total : 0);
  const [w, h] = res === 2160 ? [3840, 2160] : [1920, 1080];
  $('#exportInfo').textContent = `${H > W ? h + '×' + w : w + '×' + h} · ${fmt(tm.total)} · khoảng ${mb >= 1000 ? (mb / 1024).toFixed(1) + ' GB' : Math.round(mb) + ' MB'}`;
}
function openExport() {
  if (!photos.length) return toast('Hãy thêm ảnh trước.', 'warn');
  if (!window.VideoEncoder || !window.AudioEncoder) return recordRealtime(); // Safari < 26, Firefox < 130
  pause(); $('#exportSetup').hidden = false; $('#exportRun').hidden = true; showExportInfo(); exportDlg.showModal();
}
async function encodeAudio(total) {
  const cfg = { codec: 'mp4a.40.2', sampleRate: AUDIO_RATE, numberOfChannels: 2, bitrate: 192000 };
  if (!(await AudioEncoder.isConfigSupported(cfg)).supported) throw new Error('Trình duyệt không mã hoá được âm thanh AAC');
  // mix the playlist offline with the exact schedule the preview uses, fading out over the last 1.5 s
  const oc = new OfflineAudioContext(2, Math.ceil(total * AUDIO_RATE), AUDIO_RATE), master = oc.createGain();
  master.connect(oc.destination);
  master.gain.setValueAtTime(1, Math.max(0, total - 1.5)); master.gain.linearRampToValueAtTime(0, total);
  scheduleSongs(oc, master, 0, total, 0);
  const mix = await oc.startRendering();
  const packets = []; let err = null;
  const enc = new AudioEncoder({ output: c => { const d = new Uint8Array(c.byteLength); c.copyTo(d); packets.push(d); }, error: e => err = e });
  enc.configure(cfg);
  const N = mix.length, ch = [mix.getChannelData(0), mix.getChannelData(1)];
  for (let s0 = 0; s0 < N && !hq.cancel; s0 += AUDIO_RATE) {
    const n = Math.min(AUDIO_RATE, N - s0), buf = new Float32Array(n * 2);
    buf.set(ch[0].subarray(s0, s0 + n)); buf.set(ch[1].subarray(s0, s0 + n), n);
    const ad = new AudioData({ format: 'f32-planar', sampleRate: AUDIO_RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: s0 * 1e6 / AUDIO_RATE, data: buf });
    enc.encode(ad); ad.close();
  }
  await enc.flush(); enc.close();
  if (err) throw err;
  return { rate: AUDIO_RATE, channels: 2, packets };
}
async function exportHQ() {
  const { res, fps } = exportChoice();
  $('#exportSetup').hidden = true; $('#exportRun').hidden = false;
  const bar = $('#exportBar'), msg = $('#exportMsg');
  hq = { cancel: false }; document.body.classList.add('recording');
  const scale = res === 2160 ? 2 : 1;
  setAspect(opts.aspect, scale);
  const w = W * S, h = H * S, tm = times(), n = Math.ceil(tm.total * fps), video = [];
  let avcC = null, err = null, venc = null;
  try {
    const vcfg = { codec: avcCodec(w, h, fps), width: w, height: h, bitrate: MBPS[res][fps] * 1e6, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality' };
    if (!(await VideoEncoder.isConfigSupported(vcfg)).supported) throw new Error(`Máy này không mã hoá được video ${res === 2160 ? '4K' : '1080p'} ${fps} fps, hãy chọn mức thấp hơn`);
    msg.textContent = 'Đang chuẩn bị âm thanh…';
    const aud = songs.length ? await encodeAudio(tm.total) : null;
    venc = new VideoEncoder({ error: e => err = e, output: (c, meta) => {
      const d = new Uint8Array(c.byteLength); c.copyTo(d); video.push({ data: d, key: c.type === 'key' });
      const ds = meta?.decoderConfig?.description;
      if (ds) avcC = new Uint8Array(ArrayBuffer.isView(ds) ? ds.buffer.slice(ds.byteOffset, ds.byteOffset + ds.byteLength) : ds.slice(0));
    } });
    venc.configure(vcfg);
    resetParticles();
    const t0 = performance.now();
    for (let f = 0; f < n && !hq.cancel && !err; f++) {
      const t = f / fps, { i } = timeline(Math.min(t, tm.total - 1e-3), tm.starts, tm.durs, tm.T);
      // the slide and the one it transitions into must be decoded, or the frame would be black
      await Promise.all(plan.slice(i, i + 2).flatMap(s => s.photos).map(j => ensure(j)?.promise));
      currentSlide = renderFrame(t, 1 / fps, tm);
      const vf = new VideoFrame(canvas, { timestamp: Math.round(t * 1e6), duration: Math.round(1e6 / fps) });
      venc.encode(vf, { keyFrame: f % (fps * 2) === 0 }); vf.close();
      while (venc.encodeQueueSize > 4) await new Promise(r => venc.addEventListener('dequeue', r, { once: true }));
      if (f % 8 === 0) {
        const done = (f + 1) / n, left = (performance.now() - t0) / 1000 / done * (1 - done);
        bar.style.width = done * 100 + '%';
        msg.textContent = `Đang dựng khung hình ${f + 1}/${n} · ${Math.round(done * 100)}%${f > fps ? ' · còn khoảng ' + fmt(left) : ''}`;
        await yieldUI();
      }
    }
    if (!hq.cancel) { msg.textContent = 'Đang hoàn tất file…'; await venc.flush(); }
    if (err) throw err;
    if (!hq.cancel) {
      if (!avcC) throw new Error('Bộ mã hoá không trả về cấu hình H.264');
      const blob = muxMP4({ width: w, height: h, fps, avcC, video, audio: aud }), a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `slideshow-${opts.style}-${H > W ? 'doc' : 'ngang'}-${res === 2160 ? '4k' : '1080p'}${fps}.mp4`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 120000);
      toast(`Đã xuất ${a.download} (${(blob.size / 1048576).toFixed(0)} MB)`, 'ok', 8000);
    } else toast('Đã huỷ xuất video.', 'warn');
  } catch (e) {
    console.error(e); toast('Không xuất được video: ' + (e.message || e), 'warn', 9000);
  } finally {
    if (venc && venc.state !== 'closed') venc.close();
    hq = null; document.body.classList.remove('recording'); exportDlg.close();
    setAspect(opts.aspect); dirty = true;
  }
}
exportDlg.addEventListener('cancel', e => { if (hq) e.preventDefault(); }); // Esc must not hide a running export
exportDlg.addEventListener('change', showExportInfo);
$('#exportGo').onclick = exportHQ;
$('#exportStop').onclick = () => { if (hq) hq.cancel = true; };

// ---------- Fallback export: records the canvas in real time (browsers without WebCodecs) ----------
let recorder = null, recAborted = false;
function recordRealtime() {
  if (!photos.length) return toast('Hãy thêm ảnh trước.', 'warn');
  const mime = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm']
    .find(m => MediaRecorder.isTypeSupported(m));
  if (!mime) return toast('Trình duyệt này không hỗ trợ ghi video. Hãy dùng Chrome hoặc Edge.', 'warn');
  audioCtx();
  const stream = canvas.captureStream(30);
  if (songs.length) audioDest.stream.getAudioTracks().forEach(t => stream.addTrack(t));
  const chunks = [];
  recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 16e6 });
  recorder.ondataavailable = e => e.data.size && chunks.push(e.data);
  recorder.onstop = () => {
    stream.getVideoTracks().forEach(t => t.stop());
    recorder = null; document.body.classList.remove('recording');
    if (recAborted) return toast('Đã huỷ xuất video.', 'warn');
    const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm', a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(chunks, { type: mime.split(';')[0] }));
    a.download = `slideshow-${opts.style}-${H > W ? 'doc' : 'ngang'}.${ext}`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    toast(`Đã xuất ${a.download}`, 'ok', 6000);
  };
  recAborted = false; restart();
  document.body.classList.add('recording');
  toast(`Đang ghi video (${fmt(times().total)}). Giữ tab này mở, không chuyển tab.`, 'info', 6000);
  Promise.all(plan[0].photos.map(j => ensure(j).promise)).then(() => { recorder.start(1000); play(); });
}
function abortRec() { if (recorder) { recAborted = true; pause(); recorder.stop(); } }
document.addEventListener('visibilitychange', () => { if (document.hidden && recorder) abortRec(); });

// ---------- Wiring ----------
function setTheme(mode) {
  document.documentElement.dataset.theme = mode;
  $('#themeIco').setAttribute('href', mode === 'dark' ? '#i-sun' : '#i-moon');
  try { localStorage.setItem(THEME_KEY, mode); } catch {}
}
$('#themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

$$('[role=tab]').forEach(b => b.onclick = () => {
  $$('[role=tab]').forEach(x => x.setAttribute('aria-selected', x === b));
  $$('[data-panel]').forEach(p => p.hidden = p.dataset.panel !== b.dataset.tab);
});

$('#styleSel').innerHTML = Object.entries(STYLES).map(([k, s]) => `<option value="${k}">${s.icon}  ${s.label}</option>`).join('');
$('#filterSel').innerHTML = Object.entries(FILTERS).map(([k, f]) => `<option value="${k}">${f.label}</option>`).join('');
$('#frameOpts').innerHTML = Object.entries(FRAMES).map(([k, f]) => `<label class="frame-opt">
  <input type="radio" name="frame" value="${k}" data-opt="frame"><span class="frame-prev">${(f.mix || [k, k]).map(m => `<i class="fp-${m}"></i>`).join('')}</span><b>${f.label}</b></label>`).join('');

for (const el of $$('[data-opt]')) {
  el.addEventListener(el.type === 'text' || el.type === 'range' ? 'input' : 'change', () => {
    if (el.type === 'radio' && !el.checked) return;
    setOpt(el.dataset.opt, readValue(el));
  });
}

$('#photoInput').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
$('#musicInput').onchange = e => { const f = [...e.target.files].filter(isAudio); if (f.length) addSongs(f); e.target.value = ''; };
$('#addPhotos').onclick = () => $('#photoInput').click();
$('#openProject').onclick = () => $('#projectInput').click();
$('#projectInput').onchange = e => { if (e.target.files[0]) importProject(e.target.files[0]); e.target.value = ''; };
$('#saveProject').onclick = exportProject;
$('#clearPhotos').onclick = clearPhotos;
$('#coverPick').onclick = () => $('#coverInput').click();
$('#coverInput').onchange = e => { const f = e.target.files[0]; if (f && isImage(f)) setCover(f); e.target.value = ''; };
$('#coverReset').onclick = () => setCover(null);
$('#musicPick').onclick = () => $('#musicInput').click();
$('#musicClear').onclick = () => setSongs([]);
$('#musicReset').onclick = () => loadDefaultMedia(true);


$('#capList').onchange = e => {
  const i = e.target.dataset.cap;
  if (i === undefined) return;
  themeCaptions(opts.style)[i].on = e.target.checked; buildPlan(); saveSoon();
};
$('#capList').onclick = e => {
  const del = e.target.closest('[data-capdel]');
  if (!del) return;
  themeCaptions(opts.style).splice(+del.dataset.capdel, 1); renderCaptions(); buildPlan(); saveSoon();
};
$('#capForm').onsubmit = e => {
  e.preventDefault();
  const top = $('#capTop').value.trim(), bottom = $('#capMain').value.trim();
  if (!bottom) return toast('Hãy nhập dòng chữ chính.', 'warn');
  themeCaptions(opts.style).push({ top, bottom, on: true, custom: true });
  $('#capTop').value = $('#capMain').value = '';
  renderCaptions(); buildPlan(); saveSoon();
};
$('#capReset').onclick = () => { delete captions[opts.style]; renderCaptions(); buildPlan(); saveSoon(); };

$('#trList').onchange = e => {
  const ids = $$('#trList input:checked').map(x => +x.value);
  if (!ids.length) { e.target.checked = true; return toast('Cần giữ ít nhất 1 hiệu ứng chuyển cảnh.', 'warn'); }
  setOpt('transitions', ids); markPresets();
};
$('#ptList').onchange = () => { setOpt('particles', $$('#ptList input:checked').map(x => x.value)); renderParticles(); };
$$('[data-ppreset]').forEach(b => b.onclick = () => { setOpt('particles', PT_PRESETS[b.dataset.ppreset]().slice()); renderParticles(); });
$$('[data-trpreset]').forEach(b => b.onclick = () => { setOpt('transitions', TR_PRESETS[b.dataset.trpreset]().slice()); renderTransitions(); });

$('#playBtn').onclick = () => playing ? pause() : play();
$('#restartBtn').onclick = () => { restart(); play(); }; // replay = from the top, playing
// Fullscreen: the real API where it exists; otherwise (iPhone Safari) the stage fills the viewport in-page.
const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
function setPseudoFs(on) {
  $('#screen').classList.toggle('is-fs', on); document.body.classList.toggle('pseudo-fs', on);
  $('#fsExit').hidden = !on;
}
function toggleFullscreen() {
  const scr = $('#screen');
  if (scr.classList.contains('is-fs')) return setPseudoFs(false);
  if (fsElement()) return (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  const req = scr.requestFullscreen || scr.webkitRequestFullscreen;
  if (!req) return setPseudoFs(true);
  try { const p = req.call(scr); if (p && p.catch) p.catch(() => setPseudoFs(true)); } catch { setPseudoFs(true); }
}
$('#fsBtn').onclick = toggleFullscreen;
$('#fsExit').onclick = e => { e.stopPropagation(); setPseudoFs(false); };
$('#screen').addEventListener('click', e => { if ($('#screen').classList.contains('is-fs') && !e.target.closest('#fsExit')) $('#playBtn').click(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#screen').classList.contains('is-fs')) setPseudoFs(false); });
$('#exportBtn').onclick = openExport;
$('#cancelRec').onclick = abortRec;

addEventListener('keydown', e => {
  if (e.target.matches('input, select, textarea') || busy() || exportDlg.open) return;
  if (e.code === 'Space') { e.preventDefault(); playing ? pause() : play(); }
  if (e.key === 'f') $('#fsBtn').click();
  if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && plan.length) { // previous / next slide
    e.preventDefault(); gotoSlide(clamp(currentSlide + (e.key === 'ArrowRight' ? 1 : -1), 0, plan.length - 1));
  }
});

// ---------- Boot ----------
setTheme(document.documentElement.dataset.theme);
checkTimes();
const restored = loadSaved();
setAspect(opts.aspect);
if (restored) { buildPlan(); syncUI(); loadDefaultMedia(); } else applyTheme('wedding');
if (glError) toast('Lỗi đồ hoạ: ' + glError, 'warn', 10000);
// Canvas text only triggers a font download on first use, so fetch every font up front.
Promise.all(Object.values(STYLES).flatMap(s => [s.title.font(40), s.sub.font(40), s.cap.top(40), s.cap.bottom(40)])
  .map(f => document.fonts.load(f, 'Aa Ắ ệ'))).catch(() => {}).then(() => { resetTitleCache(); clearCaps(); dirty = true; });
requestAnimationFrame(frame);
