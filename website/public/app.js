(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const MAX_BYTES = 250 * 1024 * 1024;
  const SILENT_DB = -60;
  const NS = 'http://www.w3.org/2000/svg';

  const SAMPLE_LABELS = {
    'lopsided-left.m4a': 'Sample, left channel only',
    'normal-stereo.m4a': 'Sample, normal stereo',
    'no-audio.mp4': 'Sample, video with no audio'
  };

  const dbText = (db) => (db == null || db <= SILENT_DB ? 'silent' : `${Math.round(db)} dB`);

  // =================================================================== scene
  // The scroll-driven 3D scene from the v2 design: a camera that moves along
  // keyframes as you scroll, left (cyan) and right (amber) waveforms, the right
  // one waking up after the fix, and the threshold planes on the rule section.

  const sampleCard = { l: '-15 dB', rBefore: 'silent', rAfter: '-15 dB', after: false };

  function setAfter(after) {
    if (after === sampleCard.after) return;
    sampleCard.after = after;
    const card = $('#sample-r-card');
    if (card) card.classList.toggle('is-after', after);
    const r = $('#sample-r');
    if (r) r.textContent = after ? sampleCard.rAfter : sampleCard.rBefore;
  }

  function startScene() {
    const c = $('#scene');
    if (!c || !c.getContext) return;
    const ctx = c.getContext('2d');

    const K = [
      { p: 0.00, yaw: 0.35, pitch: 0.32, dist: 3.4, ox: 0.8, mix: 0, pl: 0 },
      { p: 0.16, yaw: 0.05, pitch: 0.12, dist: 2.3, ox: 0.36, mix: 0, pl: 0 },
      { p: 0.30, yaw: 0.55, pitch: 0.38, dist: 2.6, ox: 0.34, mix: 1, pl: 0 },
      { p: 0.46, yaw: -0.3, pitch: 0.75, dist: 4.2, ox: 0.5, mix: 1, pl: 0 },
      { p: 0.64, yaw: 0.25, pitch: 0.22, dist: 2.7, ox: 0.33, mix: 1, pl: 1 },
      { p: 0.82, yaw: -1.25, pitch: 0.45, dist: 3.4, ox: 0.72, mix: 1, pl: 0 },
      { p: 1.00, yaw: -2.6, pitch: 1.1, dist: 5.2, ox: 0.5, mix: 1, pl: 0 }
    ];
    const ease = (x) => x * x * (3 - 2 * x);
    const target = (p) => {
      let i = 0;
      while (i < K.length - 2 && p > K[i + 1].p) i++;
      const a = K[i], b = K[i + 1];
      const f = ease(Math.max(0, Math.min(1, (p - a.p) / (b.p - a.p))));
      const o = {};
      for (const k in a) o[k] = a[k] + (b[k] - a[k]) * f;
      return o;
    };

    const cam = { ...K[0] };
    const mouse = { x: 0, y: 0 };
    let p = 0;
    let t = 0;
    const parts = Array.from({ length: 320 }, () => ({
      x: (Math.random() * 2 - 1) * 3.2, y: Math.random() * 2.6 - 0.8, z: (Math.random() * 2 - 1) * 3.2, s: Math.random()
    }));

    const reveal = () => {
      const se = document.scrollingElement;
      const vh = innerHeight;
      p = Math.max(0, Math.min(1, se.scrollTop / Math.max(1, se.scrollHeight - vh)));
      if (reduceMotion) return;
      // At the bottom of the page nothing can scroll higher, so finish every reveal there.
      const atEnd = se.scrollTop + vh >= se.scrollHeight - 2;
      $$('[data-reveal]').forEach((el) => {
        const r = el.getBoundingClientRect();
        const d = parseFloat(el.dataset.delay || 0);
        const inView = r.top < vh;
        const q = el.closest('#top') || (atEnd && inView) ? 1 : Math.max(0, Math.min(1, (vh - r.top) / (vh * 0.35) - d * 1.5));
        let e = 1 - Math.pow(1 - q, 3);
        if (e > 0.97) e = 1;
        el.style.opacity = e;
        el.style.transform = e < 1 ? `perspective(1200px) translateY(${(1 - e) * 70}px) rotateX(${(1 - e) * 22}deg)` : '';
        el.style.filter = e < 1 ? `blur(${(1 - e) * 8}px)` : '';
        el.style.transformOrigin = '50% 100%';
      });
    };
    addEventListener('scroll', reveal, { passive: true });
    addEventListener('resize', reveal);
    addEventListener('pointermove', (e) => { mouse.x = e.clientX / innerWidth - 0.5; mouse.y = e.clientY / innerHeight - 0.5; });
    reveal();

    const CY = [0.82, 0.14, 200];
    const AM = [0.84, 0.14, 75];
    const col = (cc, a) => `oklch(${cc[0]} ${cc[1]} ${cc[2]} / ${a})`;

    const frame = () => {
      requestAnimationFrame(frame);
      if (!reduceMotion) t += 0.016;
      const dpr = Math.min(2, devicePixelRatio || 1);
      const w = c.clientWidth;
      const h = c.clientHeight;
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#07080a';
      ctx.fillRect(0, 0, w, h);

      const tg = target(p);
      for (const k in cam) cam[k] += (tg[k] - cam[k]) * (reduceMotion ? 1 : 0.07);
      setAfter(cam.mix > 0.5);

      const narrow = w < 820;
      const motion = reduceMotion ? 0 : 1;
      const yaw = cam.yaw + (mouse.x * 0.35 + Math.sin(t * 0.2) * 0.05) * motion;
      const pitch = cam.pitch + mouse.y * 0.15 * motion;
      const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
      const s = Math.min(w * (narrow ? 0.4 : 0.32), h * 0.5);
      const cx = w * (narrow ? 0.5 : cam.ox);
      const cyS = h * (narrow ? 0.62 : 0.55);
      const proj = (x, y, z) => {
        const x1 = x * cy - z * sy, z1 = x * sy + z * cy;
        const y1 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
        const f = cam.dist / Math.max(0.3, z2 + cam.dist);
        return [cx + x1 * s * f, cyS - y1 * s * f, f];
      };

      // floor grid
      ctx.lineWidth = 1;
      for (let i = -8; i <= 8; i++) {
        const v = i / 4, a = 0.07 * (1 - Math.abs(i) / 9);
        ctx.strokeStyle = `rgba(255,255,255,${a})`;
        let A = proj(v, -0.55, -2), B = proj(v, -0.55, 2);
        ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.stroke();
        A = proj(-2, -0.55, v); B = proj(2, -0.55, v);
        ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.stroke();
      }
      ctx.globalCompositeOperation = 'lighter';

      // particles
      for (const q of parts) {
        if (!reduceMotion) { q.y += 0.0012 + q.s * 0.001; if (q.y > 1.9) q.y = -0.8; }
        const P = proj(q.x, q.y, q.z);
        const r = Math.max(0.3, P[2] * (0.6 + q.s * 1.4));
        ctx.fillStyle = col(q.s > 0.5 ? CY : AM, 0.12 + q.s * 0.35);
        ctx.beginPath(); ctx.arc(P[0], P[1], r, 0, 6.283); ctx.fill();
      }

      // threshold planes: the rule (louder side vs a side 20 dB quieter)
      if (cam.pl > 0.02) {
        [[0.22, CY, 'louder side'], [0.06, AM, '20 dB quieter or more: fixed']].forEach(([y, cc, label]) => {
          const pts = [[-1.3, y, -1.05], [1.3, y, -1.05], [1.3, y, 1.05], [-1.3, y, 1.05]].map((v) => proj(...v));
          ctx.beginPath();
          pts.forEach((P, i) => (i ? ctx.lineTo(P[0], P[1]) : ctx.moveTo(P[0], P[1])));
          ctx.closePath();
          ctx.fillStyle = col(cc, 0.07 * cam.pl); ctx.fill();
          ctx.strokeStyle = col(cc, 0.6 * cam.pl); ctx.stroke();
          ctx.font = "500 12px 'IBM Plex Mono', monospace";
          ctx.fillStyle = col(cc, 0.95 * cam.pl);
          ctx.textAlign = 'left';
          ctx.fillText(label, pts[1][0] + 8, pts[1][1]);
        });
      }

      // waterfalls: left ear (cyan) always on, right ear (amber) wakes up with the fix
      const ROWS = 30, N = 110;
      const sig = (u, k) => {
        const env = 0.55 + 0.45 * Math.sin(u * 2.1 + k * 0.33 + t * 0.7);
        return 0.34 * env * Math.sin(u * 20 + t * 4.2 - k * 0.5) * Math.sin(u * Math.PI);
      };
      for (let k = ROWS - 1; k >= 0; k--) {
        const z = -1 + (k / (ROWS - 1)) * 2, a = Math.pow(1 - k / ROWS, 1.4);
        [[-1.2, CY, 1], [0.2, AM, cam.mix]].forEach(([x0, cc, amp]) => {
          ctx.beginPath();
          for (let i = 0; i <= N; i++) {
            const u = i / N, P = proj(x0 + u, sig(u, k) * amp, z);
            i ? ctx.lineTo(P[0], P[1]) : ctx.moveTo(P[0], P[1]);
          }
          const dead = cc === AM ? 1 - Math.min(1, amp * 3) : 0;
          ctx.strokeStyle = dead > 0.5 ? `rgba(150,148,140,${0.05 + a * 0.25})` : col(cc, 0.08 + a * 0.8);
          ctx.lineWidth = k < 2 ? 2.2 : 1;
          if (k < 2 && dead <= 0.5) { ctx.shadowBlur = 18; ctx.shadowColor = col(cc, 1); } else ctx.shadowBlur = 0;
          ctx.stroke();
        });
      }
      ctx.shadowBlur = 0;
      ctx.globalCompositeOperation = 'source-over';
      ctx.font = "500 11px 'IBM Plex Mono', monospace";
      ctx.textAlign = 'center';
      ctx.fillStyle = '#8d8c87';
      const clamp = (x) => Math.max(50, Math.min(w - 50, x));
      const pl = proj(-0.7, 0.55, -1.05), pr = proj(0.7, 0.55, -1.05);
      ctx.fillText('LEFT EAR', clamp(pl[0]), pl[1]);
      ctx.fillText('RIGHT EAR', clamp(pr[0]), pr[1]);
    };
    frame();
  }

  // =============================================================== level bars

  function levelRow(side, series, avgDb) {
    const row = document.createElement('div');
    row.className = `level level--${side}`;
    if (avgDb <= SILENT_DB) row.dataset.silent = '';
    const name = side === 'l' ? 'Left' : 'Right';

    const ch = document.createElement('span');
    ch.className = 'level-ch';
    ch.textContent = side.toUpperCase();
    ch.setAttribute('aria-hidden', 'true');

    const height = 28;
    const last = Math.max(1, series.length - 1);
    const points = series.map((db, i) => {
      const clamped = Math.min(0, Math.max(-60, db));
      const h = Math.max(0.8, ((clamped + 60) / 60) * height);
      return `L${i} ${(height - h).toFixed(2)}`;
    });
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'level-bars');
    svg.setAttribute('viewBox', `0 0 ${last} ${height}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `${name} channel level over time, ${dbText(avgDb)} on average`);
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', `M0 ${height} ${points.join(' ')} L${last} ${height} Z`);
    svg.appendChild(path);

    const value = document.createElement('span');
    value.className = 'level-db';
    value.textContent = dbText(avgDb);

    row.append(ch, svg, value);
    return row;
  }

  // "before" shows the file as it is; "after" shows the repaired result, where the
  // louder side plays in both ears.
  function renderLevels(container, analysis, view) {
    container.replaceChildren();
    const { timeline, levels, side } = analysis;
    if (!timeline || !levels) return;
    let left = timeline.left, right = timeline.right;
    let leftAvg = levels.left.avgDb, rightAvg = levels.right.avgDb;
    if (view === 'after' && analysis.outcome === 'fix') {
      const loud = side === 'left' ? [timeline.left, levels.left.avgDb] : [timeline.right, levels.right.avgDb];
      [left, right] = [loud[0], loud[0]];
      [leftAvg, rightAvg] = [loud[1], loud[1]];
    }
    container.append(levelRow('l', left, leftAvg), levelRow('r', right, rightAvg));
  }

  // ==================================================================== tool

  const tool = $('#tool');
  const fileInput = $('#file-input');
  const drop = $('#drop');
  const audio = $('#res-audio');
  let lastResult = null;

  function setState(state) {
    tool.dataset.state = state;
    $$('[data-panel]', tool).forEach((panel) => { panel.hidden = panel.dataset.panel !== state; });
    if (state !== 'done') stopAudio();
  }

  // ------------------------------------------------------------ listening

  const LISTEN_LABELS = {
    fixed: 'Playing: fixed audio, in both ears',
    original: 'Playing: original audio',
    left: 'Playing: left side in both ears',
    right: 'Playing: right side in both ears'
  };

  function stopAudio() {
    if (!audio) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    $$('[data-play]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
  }

  // Switch what the player plays. Keeps the position, so before and after can be
  // compared at the same moment; keeps playing if it was playing.
  function playVersion(kind, { start = false } = {}) {
    if (!lastResult || !audio) return;
    const src = `/api/play/${lastResult.id}/${kind}`;
    $('#listen-label').textContent = LISTEN_LABELS[kind];
    $$('[data-play]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.play === kind)));
    const wasPlaying = !audio.paused;
    const at = audio.currentTime || 0;
    if (audio.getAttribute('src') !== src) {
      audio.setAttribute('src', src);
      audio.addEventListener('loadedmetadata', () => {
        if (at > 0) audio.currentTime = Math.min(at, audio.duration || at);
        if (wasPlaying || start) audio.play().catch(() => {});
      }, { once: true });
      audio.load();
    } else if (start) {
      audio.play().catch(() => {});
    }
  }

  function scrollToTool() {
    const r = tool.getBoundingClientRect();
    if (r.top < 0 || r.bottom > innerHeight) {
      $('#top').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    }
  }

  const formatDuration = (s) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);
  const channelLabel = (n) => (n === 1 ? 'mono' : n === 2 ? 'stereo' : n === 6 ? '5.1' : n === 8 ? '7.1' : `${n} channels`);

  const ERROR_TITLES = {
    'no-audio': 'No audio in this file',
    unreadable: 'We could not read this file',
    'decode-failed': 'We could not decode the audio',
    'too-large': 'That file is too large',
    busy: 'The server is busy',
    network: 'The connection dropped'
  };

  function showError(title, message) {
    setState('error');
    $('#err-title').textContent = title;
    $('#err-message').textContent = message;
    $('#err-title').focus({ preventScroll: true });
  }

  function showResult(result, displayName) {
    lastResult = result;
    setState('done');

    const look = {
      fix: ['Fixed', 'dot--l'],
      preserve: ['Left as it is', 'dot--muted'],
      silent: ['Nothing to fix', 'dot--muted']
    }[result.outcome] || ['Done', 'dot--muted'];
    $('#res-title').textContent = look[0];
    $('#res-dot').className = `dot ${look[1]}`;

    const f = result.file;
    $('#res-file').textContent = `${displayName}, ${formatDuration(f.durationSeconds)}, ${f.codec.toUpperCase()}, ${channelLabel(f.channels)}`;
    $('#res-reason').textContent = result.reason;

    const notes = [];
    if (result.note) notes.push(result.note);
    if (result.outcome === 'preserve') notes.push('Your original audio is copied unchanged into an MKA file, so nothing is lost.');
    $('#res-note').textContent = notes.join(' ');
    $('#res-note').hidden = notes.length === 0;

    $('#res-view').hidden = result.outcome !== 'fix';
    $('#res-listen').hidden = result.outcome === 'silent';
    // A fix opens on "After", so the player is ready with the fixed audio.
    setView(result.outcome === 'fix' ? 'after' : 'before');
    if (result.outcome === 'preserve') playVersion('original');

    const primary = $('#dl-primary');
    const secondary = $('#dl-secondary');
    $('#res-actions').hidden = false;
    secondary.hidden = true;
    if (result.outcome === 'fix') {
      primary.textContent = 'Download fixed audio';
      primary.href = `/api/download/${result.id}/fixed`;
      secondary.textContent = 'Original audio';
      secondary.href = `/api/download/${result.id}/original`;
      secondary.hidden = false;
    } else if (result.outcome === 'preserve') {
      primary.textContent = 'Download original audio';
      primary.href = `/api/download/${result.id}/original`;
    } else {
      $('#res-actions').hidden = true;
    }

    // The safety net, like the extension's Force left / Force right.
    const force = $('#res-force');
    force.hidden = !(result.actions && result.actions.force);
    $('#dl-left').href = `/api/download/${result.id}/left`;
    $('#dl-right').href = `/api/download/${result.id}/right`;

    $('#res-title').focus({ preventScroll: true });
  }

  function setView(view) {
    $$('#res-view button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    if (!lastResult) return;
    renderLevels($('#res-levels'), lastResult, view);
    if (lastResult.outcome === 'fix') playVersion(view === 'after' ? 'fixed' : 'original');
  }

  function analyze(file, displayName) {
    if (!file) return;
    if (file.size === 0) { showError('That file is empty', 'The file has no data. Choose a different file.'); return; }
    if (file.size > MAX_BYTES) { showError(ERROR_TITLES['too-large'], 'Files can be up to 250 MB. Choose a smaller file, or trim it first.'); return; }

    setState('working');
    $('#work-name').textContent = displayName;
    $('#work-status').textContent = 'Uploading, 0%';
    $('#work-progress').setAttribute('aria-valuenow', '0');
    $('#work-bar').style.setProperty('--p', '0');

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/analyze?name=${encodeURIComponent(file.name || 'audio')}`);
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const pct = Math.round((event.loaded / event.total) * 100);
      $('#work-status').textContent = `Uploading, ${pct}%`;
      $('#work-progress').setAttribute('aria-valuenow', String(pct));
      $('#work-bar').style.setProperty('--p', String(pct / 100));
    };
    xhr.upload.onload = () => {
      $('#work-status').textContent = 'Checking both channels';
      $('#work-bar').style.setProperty('--p', '1');
    };
    xhr.onload = () => {
      let body = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* handled below */ }
      if (xhr.status === 200 && body) return showResult(body, displayName);
      const code = body && body.code;
      const message = (body && body.message) || 'Something went wrong. Try again.';
      showError(ERROR_TITLES[code] || 'Can’t process', xhr.status === 422 ? `${message} Try a different file.` : message);
    };
    xhr.onerror = () => showError(ERROR_TITLES.network, 'Check your connection and try again.');
    xhr.send(file);
  }

  async function runSample(name) {
    scrollToTool();
    setState('working');
    $('#work-name').textContent = SAMPLE_LABELS[name] || name;
    $('#work-status').textContent = 'Loading the sample';
    $('#work-bar').style.setProperty('--p', '0');
    try {
      const response = await fetch(`/samples/${name}`);
      if (!response.ok) throw new Error('missing');
      const blob = await response.blob();
      analyze(new File([blob], name, { type: blob.type }), SAMPLE_LABELS[name] || name);
    } catch {
      showError('The sample did not load', 'Check your connection and try again.');
    }
  }

  function reset() {
    lastResult = null;
    fileInput.value = '';
    setState('idle');
    fileInput.focus({ preventScroll: true });
  }

  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) analyze(file, file.name);
  });

  // "Check a file" in the nav and the finale: go to the tool and open the picker.
  $$('[data-pick]').forEach((link) => link.addEventListener('click', (event) => {
    event.preventDefault();
    if (tool.dataset.state !== 'idle') reset();
    $('#top').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    fileInput.click();
  }));

  $$('[data-sample]').forEach((button) => button.addEventListener('click', () => runSample(button.dataset.sample)));
  $$('[data-reset]').forEach((button) => button.addEventListener('click', reset));
  $$('#res-view button').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
  $$('[data-play]').forEach((button) => button.addEventListener('click', () => playVersion(button.dataset.play, { start: true })));

  // Drag and drop. A file dropped outside the zone must not navigate the page away.
  addEventListener('dragover', (event) => event.preventDefault());
  addEventListener('drop', (event) => event.preventDefault());
  ['dragenter', 'dragover'].forEach((type) => drop.addEventListener(type, (event) => { event.preventDefault(); drop.dataset.drag = ''; }));
  ['dragleave', 'dragend'].forEach((type) => drop.addEventListener(type, () => { delete drop.dataset.drag; }));
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    delete drop.dataset.drag;
    const file = event.dataTransfer && event.dataTransfer.files[0];
    if (file) analyze(file, file.name);
  });

  // ======================================== sample numbers: the tool's real analysis

  fetch('/samples/analysis.json')
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error('missing'))))
    .then((data) => {
      const fixed = data.fixed;
      sampleCard.l = dbText(fixed.levels.left.avgDb);
      sampleCard.rBefore = dbText(fixed.levels.right.avgDb);
      sampleCard.rAfter = dbText(fixed.side === 'left' ? fixed.levels.left.avgDb : fixed.levels.right.avgDb);
      $('#sample-l').textContent = sampleCard.l;
      $('#sample-r').textContent = sampleCard.after ? sampleCard.rAfter : sampleCard.rBefore;
    })
    .catch(() => { /* the cards keep their built-in values */ });

  setState('idle');
  startScene();
})();
