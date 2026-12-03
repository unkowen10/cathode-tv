/* CATHODE - retro TV audio visualizer demo */
(() => {
  'use strict';

  const canvas = document.getElementById('crt');
  const ctx = canvas.getContext('2d');
  const art = document.getElementById('art');
  const screen = document.getElementById('screen');
  const osd = document.getElementById('osd');
  const osdCh = document.getElementById('osdCh');
  const osdSrc = document.getElementById('osdSrc');
  const led = document.getElementById('led');
  const hint = document.getElementById('hint');

  const btnIdle = document.getElementById('btnIdle');
  const btnDemo = document.getElementById('btnDemo');
  const btnMic = document.getElementById('btnMic');
  const modeBtns = [...document.querySelectorAll('[data-mode]')];
  const knobMode = document.getElementById('knobMode');
  const knobPower = document.getElementById('knobPower');

  /* ---------- state ---------- */
  const S = {
    power: false,          // tv on/off
    source: 'idle',        // idle | demo | mic
    mode: 'art',           // art | meter | spectrum
    knobRot: 0,
  };

  const NOW_PLAYING = {
    demo: { img: 'img/album-art.jpg', ch: 'CH 03', title: 'DESERT FREQUENCY · CATHODE' },
    mic:  { img: 'img/onair.jpg',     ch: 'CH 04', title: 'LIVE INPUT · ON AIR' },
  };
  // preload artwork so a channel switch never shows a dark screen
  for (const k in NOW_PLAYING) { const im = new Image(); im.src = NOW_PLAYING[k].img; }

  /* ---------- canvas sizing ---------- */
  let W = 0, H = 0, DPR = 1;
  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    const r = screen.getBoundingClientRect();
    W = Math.max(2, Math.round(r.width * DPR));
    H = Math.max(2, Math.round(r.height * DPR));
    canvas.width = W; canvas.height = H;
    ctx.imageSmoothingEnabled = false;
  }
  new ResizeObserver(resize).observe(screen);
  resize();

  /* ---------- static noise ---------- */
  const noise = document.createElement('canvas');
  const nctx = noise.getContext('2d');
  const NW = 192, NH = 144;
  noise.width = NW; noise.height = NH;
  const nImg = nctx.createImageData(NW, NH);

  let rollY = -1, rollSpeed = 0;      // rolling band
  let slipY = 0, slipFrames = 0;      // vertical sync slip
  let nextRollAt = performance.now() + 2500;
  let hueFlicker = 0;

  function drawStatic(now) {
    const d = nImg.data;
    for (let i = 0; i < d.length; i += 4) {
      const v = (Math.random() * 255) | 0;
      d[i] = v; d[i + 1] = v; d[i + 2] = v;
      d[i + 3] = 255;
    }
    // faint chroma speckle
    for (let k = 0; k < 260; k++) {
      const p = ((Math.random() * NW * NH) | 0) * 4;
      d[p] = 180 + Math.random() * 75; d[p + 1] = 60; d[p + 2] = 120;
    }
    nctx.putImageData(nImg, 0, 0);

    // schedule a rolling band every few seconds
    if (rollY < 0 && now > nextRollAt) {
      rollY = -NH * 0.2;
      rollSpeed = 2 + Math.random() * 3;
    }
    // rare vertical sync slip
    if (slipFrames === 0 && Math.random() < 0.004) {
      slipFrames = 10 + (Math.random() * 14 | 0);
    }
    if (slipFrames > 0) { slipY = (Math.random() * 24 - 12) | 0; slipFrames--; }
    else slipY = 0;

    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.translate(0, slipY * DPR);
    ctx.drawImage(noise, 0, 0, W, H);

    // rolling bright band
    if (rollY >= 0) {
      rollY += rollSpeed;
      const y = (rollY / NH) * H;
      const bandH = H * 0.16;
      const g = ctx.createLinearGradient(0, y, 0, y + bandH);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(0.5, 'rgba(255,255,255,0.20)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, y, W, bandH);
      if (rollY > NH * 1.3) { rollY = -1; nextRollAt = now + 3000 + Math.random() * 5000; }
    }
    ctx.restore();

    // hum bars drifting slowly upward
    hueFlicker = (hueFlicker + 1) % 100000;
    const humY = ((now / 40) % (H * 1.4)) - H * 0.2;
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(0, H - humY, W, H * 0.05);
    ctx.fillRect(0, H - humY - H * 0.5, W, H * 0.05);
  }

  /* ---------- audio engine ---------- */
  let AC = null, analyser = null, master = null;
  let freq = null, wave = null;
  let srcNode = null, srcKind = null, micStream = null;

  function ensureCtx() {
    if (AC) return;
    AC = new (window.AudioContext || window.webkitAudioContext)();
    analyser = AC.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.82;
    master = AC.createGain();
    master.gain.value = 0.85;
    freq = new Uint8Array(analyser.frequencyBinCount);
    wave = new Float32Array(analyser.fftSize);
  }

  function connectSource(node, kind) {
    disconnectSource();
    srcNode = node; srcKind = kind;
    node.connect(analyser);
    analyser.connect(master);
    master.connect(AC.destination);
  }

  function disconnectSource() {
    if (srcNode) { try { srcNode.disconnect(); } catch (e) {} }
    if (srcKind === 'demo' && srcNode && srcNode.stopSeq) srcNode.stopSeq();
    if (micStream) { micStream.getTracks().forEach(t => t.stop()); micStream = null; }
    srcNode = null; srcKind = null;
    if (analyser) { try { analyser.disconnect(); } catch (e) {} }
  }

  /* ---------- demo synth groove ---------- */
  function startDemoSynth() {
    ensureCtx();
    AC.resume();
    const out = AC.createGain();
    out.gain.value = 1;

    const BPM = 96, SPB = 60 / BPM, STEP = SPB / 4; // 16ths
    const bassNotes = [55, 55, 0, 55, 65.41, 0, 49, 49, 0, 49, 58.27, 0, 55, 0, 73.42, 65.41];
    let step = 0, timer = null, nextT = AC.currentTime + 0.08;

    function kick(t) {
      const o = AC.createOscillator(), g = AC.createGain();
      o.frequency.setValueAtTime(130, t);
      o.frequency.exponentialRampToValueAtTime(38, t + 0.12);
      g.gain.setValueAtTime(0.9, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      o.connect(g).connect(out); o.start(t); o.stop(t + 0.26);
    }
    function hat(t, open) {
      const len = open ? 0.09 : 0.03;
      const b = AC.createBuffer(1, AC.sampleRate * len, AC.sampleRate);
      const ch = b.getChannelData(0);
      for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / ch.length);
      const s = AC.createBufferSource(); s.buffer = b;
      const f = AC.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7000;
      const g = AC.createGain(); g.gain.value = open ? 0.16 : 0.10;
      s.connect(f).connect(g).connect(out); s.start(t);
    }
    function bass(t, hz) {
      const o = AC.createOscillator(); o.type = 'sawtooth'; o.frequency.value = hz;
      const f = AC.createBiquadFilter(); f.type = 'lowpass';
      f.frequency.setValueAtTime(700, t);
      f.frequency.exponentialRampToValueAtTime(180, t + STEP * 0.9);
      const g = AC.createGain();
      g.gain.setValueAtTime(0.28, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + STEP * 0.95);
      o.connect(f).connect(g).connect(out); o.start(t); o.stop(t + STEP);
    }
    function blip(t, hz) {
      const o = AC.createOscillator(); o.type = 'square'; o.frequency.value = hz;
      const g = AC.createGain();
      g.gain.setValueAtTime(0.05, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      o.connect(g).connect(out); o.start(t); o.stop(t + 0.14);
    }
    const arp = [440, 523.25, 659.25, 783.99];

    function schedule() {
      while (nextT < AC.currentTime + 0.15) {
        const s16 = step % 16, bar = (step / 16) | 0;
        if (s16 === 0 || s16 === 8 || (s16 === 14 && bar % 2 === 1)) kick(nextT);
        if (s16 % 2 === 0) hat(nextT, s16 % 4 === 2);
        const n = bassNotes[s16];
        if (n) bass(nextT, n);
        if (s16 % 4 === 2 && bar % 2 === 0) blip(nextT, arp[(bar + s16) % 4]);
        step++; nextT += STEP;
      }
      timer = setTimeout(schedule, 40);
    }
    schedule();
    out.stopSeq = () => { clearTimeout(timer); try { out.disconnect(); } catch (e) {} };
    connectSource(out, 'demo');
  }

  async function startMic() {
    ensureCtx();
    AC.resume();
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } });
      const src = AC.createMediaStreamSource(micStream);
      // monitor only through analyser, not speakers (avoid feedback)
      disconnectSource();
      srcNode = src; srcKind = 'mic';
      src.connect(analyser);
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ---------- visuals ---------- */
  const BAR_N = 42;
  const peaks = new Float32Array(BAR_N).fill(0);
  let bassEnergy = 0, artScale = 1;

  function lowBand() {
    if (!fake) analyser.getByteFrequencyData(freq);
    let s = 0;
    for (let i = 2; i < 14; i++) s += freq[i];
    return s / (12 * 255);
  }

  function drawArtFrame() {
    // canvas stays clear over the artwork; beat pulses the image
    ctx.clearRect(0, 0, W, H);
    const e = lowBand();
    bassEnergy = Math.max(e, bassEnergy * 0.90);
    const target = 1 + bassEnergy * 0.045;
    artScale += (target - artScale) * 0.35;
    art.style.transform = 'scale(' + artScale.toFixed(4) + ')';
  }

  function drawMeterStrip() {
    // slim spectrum strip along the bottom of the artwork
    drawArtFrame();
    const stripH = H * 0.16, padX = W * 0.05, padB = H * 0.045;
    const bw = (W - padX * 2) / BAR_N;
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(0, H - stripH - padB * 2, W, stripH + padB * 2);
    const grad = ctx.createLinearGradient(0, H - padB, 0, H - padB - stripH);
    grad.addColorStop(0, 'rgba(255,196,107,0.95)');
    grad.addColorStop(1, 'rgba(255,120,60,0.9)');
    ctx.fillStyle = grad;
    ctx.shadowColor = 'rgba(255,170,80,0.5)';
    ctx.shadowBlur = 10 * DPR;
    for (let i = 0; i < BAR_N; i++) {
      const idx = Math.floor(Math.pow(i / BAR_N, 1.35) * freq.length * 0.72) + 2;
      const v = freq[idx] / 255;
      const h = Math.max(v * stripH, 2 * DPR);
      const x = padX + i * bw;
      ctx.fillRect(x + bw * 0.2, H - padB - h, bw * 0.6, h);
      peaks[i] = Math.max(peaks[i] - 0.014, v);
      ctx.fillRect(x + bw * 0.2, H - padB - peaks[i] * stripH - 2 * DPR, bw * 0.6, 2 * DPR);
    }
    ctx.shadowBlur = 0;
  }

  function drawSpectrum() {
    analyserSafeFreq();
    ctx.fillStyle = 'rgba(3,10,12,0.34)';
    ctx.fillRect(0, 0, W, H);
    const padX = W * 0.06, padB = H * 0.10, padT = H * 0.14;
    const bw = (W - padX * 2) / BAR_N;
    const grad = ctx.createLinearGradient(0, H - padB, 0, padT);
    grad.addColorStop(0, 'rgba(255,196,107,0.95)');
    grad.addColorStop(1, 'rgba(255,110,60,0.95)');
    ctx.fillStyle = grad;
    ctx.shadowColor = 'rgba(255,170,80,0.5)';
    ctx.shadowBlur = 14 * DPR;
    for (let i = 0; i < BAR_N; i++) {
      const idx = Math.floor(Math.pow(i / BAR_N, 1.35) * freq.length * 0.72) + 2;
      const v = freq[idx] / 255;
      const h = Math.max(v * (H - padT - padB), 2 * DPR);
      const x = padX + i * bw;
      ctx.fillRect(x + bw * 0.16, H - padB - h, bw * 0.68, h);
      peaks[i] = Math.max(peaks[i] - 0.012, v);
      const py = H - padB - peaks[i] * (H - padT - padB);
      ctx.fillRect(x + bw * 0.16, py - 2 * DPR, bw * 0.68, 2 * DPR);
      ctx.save();
      ctx.globalAlpha = 0.14;
      ctx.fillRect(x + bw * 0.16, H - padB + 2 * DPR, bw * 0.68, h * 0.28);
      ctx.restore();
    }
    // phosphor trace on top
    if (!fake) analyser.getFloatTimeDomainData(wave);
    ctx.beginPath();
    const mid = H * 0.42, amp = H * 0.2;
    for (let i = 0; i < wave.length; i++) {
      const x = (i / (wave.length - 1)) * W;
      const y = mid + wave[i] * amp;
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(255,238,205,0.9)';
    ctx.lineWidth = 2 * DPR;
    ctx.shadowColor = 'rgba(255,220,160,0.7)';
    ctx.shadowBlur = 10 * DPR;
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  function analyserSafeFreq() { if (!fake) analyser.getByteFrequencyData(freq); }

  let lastMode = 'art';

  function drawIdleFrame(now) {
    drawStatic(now);
  }

  /* ---------- simulated signal (no audio needed; QA + preview) ---------- */
  let fake = false;
  function fakeData(now) {
    if (!freq) { freq = new Uint8Array(1024); wave = new Float32Array(2048); }
    const t = now / 1000;
    const beat = Math.pow(Math.max(0, Math.sin(t * Math.PI * 1.6)), 8); // 96bpm kick bump
    for (let i = 0; i < freq.length; i++) {
      const p = i / freq.length;
      const base = Math.exp(-p * 6) * 190;
      const wob = Math.sin(t * 2.2 + i * 0.11) * 26 + Math.sin(t * 5.1 + i * 0.031) * 18;
      let v = base + wob + beat * Math.exp(-p * 10) * 120;
      if (i % 37 === 0) v += 40 + 30 * Math.sin(t * 3 + i);
      freq[i] = Math.max(0, Math.min(255, v | 0));
    }
    for (let i = 0; i < wave.length; i++) {
      const p = i / wave.length;
      wave[i] = Math.sin(p * 40 + t * 9) * 0.35 * (0.5 + beat * 0.8)
              + Math.sin(p * 130 + t * 23) * 0.12;
    }
  }

  /* silence detection: keep the picture even on near-silent input */
  let osdTimer = 0;
  function setOsd(ch, src, flash) {
    osdCh.textContent = ch;
    osdSrc.textContent = src;
    osd.classList.add('show');
    if (flash) { osd.classList.remove('flash'); void osd.offsetWidth; osd.classList.add('flash'); }
    clearTimeout(osdTimer);
    osdTimer = setTimeout(() => osd.classList.remove('show'), 3200);
  }

  /* ---------- main loop ---------- */
  function frame(now) {
    requestAnimationFrame(frame);
    if (!S.power) {
      art.classList.remove('show');
      ctx.fillStyle = '#040503';
      ctx.fillRect(0, 0, W, H);
      // faint standby glow
      const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W * 0.5);
      g.addColorStop(0, 'rgba(60,54,40,0.14)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      return;
    }
    if (S.source === 'idle' || (!analyser && !fake)) {
      art.classList.remove('show');
      drawIdleFrame(now);
      return;
    }
    // playing: show the artwork of what is on
    if (S.mode !== lastMode) {
      ctx.fillStyle = '#020a0c'; ctx.fillRect(0, 0, W, H);
      lastMode = S.mode;
    }
    if (fake) fakeData(now);
    if (S.mode === 'spectrum') {
      art.classList.remove('show');
      art.style.transform = '';
      drawSpectrum();
    } else {
      art.classList.add('show');
      if (S.mode === 'meter') drawMeterStrip();
      else drawArtFrame();
    }
  }
  requestAnimationFrame(frame);

  /* ---------- UI ---------- */
  function refreshUI() {
    btnIdle.classList.toggle('active', S.power && S.source === 'idle');
    btnDemo.classList.toggle('active', S.power && S.source === 'demo');
    btnMic.classList.toggle('active', S.power && S.source === 'mic');
    modeBtns.forEach(b => b.classList.toggle('active', b.dataset.mode === S.mode));
    knobMode.style.setProperty('--rot', (S.knobRot % 360) + 'deg');
    led.className = 'led' + (S.power ? (S.source === 'idle' ? ' standby' : ' on') : '');
    hint.textContent = !S.power
      ? 'The set is off. Press POWER or pick a source.'
      : S.source === 'idle'
        ? 'Nothing playing. Just snow, the way it should be.'
        : S.source === 'demo'
          ? 'Demo track on. The screen shows its artwork; the PICTURE knob adds a meter strip.'
          : 'Mic is live. Play music near your device and the broadcast card stays on.';
  }

  function osdFor() {
    if (S.source === 'idle') return { ch: 'CH 03', title: 'NO SIGNAL' };
    return NOW_PLAYING[S.source];
  }

  function powerOn() {
    S.power = true;
    const o = osdFor();
    setOsd(o.ch, o.title, true);
    refreshUI();
  }
  function powerOff() {
    S.power = false;
    setOsd('CH --', 'STANDBY');
    refreshUI();
  }

  btnIdle.addEventListener('click', () => {
    disconnectSource();
    S.source = 'idle';
    if (!S.power) powerOn(); else setOsd('CH 03', 'NO SIGNAL', true);
    refreshUI();
  });
  btnDemo.addEventListener('click', () => {
    startDemoSynth();
    S.source = 'demo';
    art.src = NOW_PLAYING.demo.img;
    if (!S.power) powerOn(); else setOsd(NOW_PLAYING.demo.ch, NOW_PLAYING.demo.title, true);
    refreshUI();
  });
  btnMic.addEventListener('click', async () => {
    const ok = await startMic();
    if (ok) {
      S.source = 'mic';
      art.src = NOW_PLAYING.mic.img;
      if (!S.power) powerOn(); else setOsd(NOW_PLAYING.mic.ch, NOW_PLAYING.mic.title, true);
    } else {
      setOsd('CH 04', 'MIC BLOCKED', true);
      S.source = 'idle';
    }
    refreshUI();
  });

  const MODES = ['art', 'meter', 'spectrum'];
  const MODE_LABEL = { art: 'ARTWORK', meter: 'ART + METER', spectrum: 'SPECTRUM' };
  function cycleMode(dir) {
    const i = MODES.indexOf(S.mode);
    S.mode = MODES[(i + dir + MODES.length) % MODES.length];
    S.knobRot += 60 * dir;
    if (S.power && S.source !== 'idle') setOsd(osdFor().ch, 'PICTURE: ' + MODE_LABEL[S.mode]);
    refreshUI();
  }
  modeBtns.forEach(b => b.addEventListener('click', () => {
    S.mode = b.dataset.mode;
    S.knobRot += 60;
    if (S.power && S.source !== 'idle') setOsd(osdFor().ch, 'PICTURE: ' + MODE_LABEL[S.mode]);
    refreshUI();
  }));
  knobMode.addEventListener('click', () => cycleMode(1));
  knobPower.addEventListener('click', () => (S.power ? powerOff() : powerOn()));

  /* ---------- QA / deep-link params ---------- */
  const q = new URLSearchParams(location.search);
  if (q.get('mode') && MODES.includes(q.get('mode'))) S.mode = q.get('mode');
  if (q.get('fake') === '1') fake = true;
  if (q.get('state') === 'playing') {
    // auto power on; start the demo groove unless running on the simulated signal
    if (!fake) { try { startDemoSynth(); } catch (e) {} }
    S.source = 'demo';
    art.src = NOW_PLAYING.demo.img;
    powerOn();
  } else if (q.get('state') === 'idle') {
    S.source = 'idle';
    powerOn();
  }
  refreshUI();
})();
