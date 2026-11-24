(() => {
  'use strict';

  const MAX_BYTES = 250 * 1024 * 1024;
  const SILENT_DB = -60;
  const NS = 'http://www.w3.org/2000/svg';
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  const SAMPLE_LABELS = {
    'lopsided-left.m4a': 'Sample, left channel only',
    'normal-stereo.m4a': 'Sample, normal stereo',
    'no-audio.mp4': 'Sample, video with no audio'
  };

  // ------------------------------------------------------------ level bars

  function dbText(db) {
    return db <= SILENT_DB ? 'silent' : `${Math.round(db)} dB`;
  }

  function levelRow(label, series, avgDb) {
    const row = document.createElement('div');
    row.className = 'level';
    if (avgDb <= SILENT_DB) row.dataset.silent = '';

    const ch = document.createElement('span');
    ch.className = 'level__ch';
    ch.textContent = label[0];
    ch.setAttribute('aria-hidden', 'true');

    // One area chart of level over time: a single path, silent stretches sit on the baseline.
    const height = 28;
    const last = Math.max(1, series.length - 1);
    const points = series.map((db, i) => {
      const clamped = Math.min(0, Math.max(-60, db));
      const h = Math.max(0.8, ((clamped + 60) / 60) * height);
      return `L${i} ${(height - h).toFixed(2)}`;
    });
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'level__bars');
    svg.setAttribute('viewBox', `0 0 ${last} ${height}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `${label} channel level over time, ${dbText(avgDb)} on average`);
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', `M0 ${height} ${points.join(' ')} L${last} ${height} Z`);
    svg.appendChild(path);

    const value = document.createElement('span');
    value.className = 'level__db fig';
    value.textContent = dbText(avgDb);

    row.append(ch, svg, value);
    return row;
  }

  // view "before" shows the file as it is; "after" shows the repaired result,
  // where the loud channel plays in both ears.
  function renderLevels(container, analysis, view) {
    container.replaceChildren();
    const { timeline, levels, side } = analysis;
    if (!timeline || !levels) return;

    let left = timeline.left;
    let right = timeline.right;
    let leftAvg = levels.left.avgDb;
    let rightAvg = levels.right.avgDb;

    if (view === 'after' && analysis.outcome === 'fix') {
      const loud = side === 'left' ? [timeline.left, levels.left.avgDb] : [timeline.right, levels.right.avgDb];
      [left, right] = [loud[0], loud[0]];
      [leftAvg, rightAvg] = [loud[1], loud[1]];
    }
    container.append(levelRow('Left', left, leftAvg), levelRow('Right', right, rightAvg));
  }

  // ------------------------------------------------------------- the tool

  const tool = $('#tool');
  const fileInput = $('#file-input');
  const drop = $('#drop');
  let lastResult = null;

  function setState(state) {
    tool.dataset.state = state;
    $$('[data-panel]', tool).forEach((panel) => { panel.hidden = panel.dataset.panel !== state; });
  }

  function scrollToTool() {
    const rect = tool.getBoundingClientRect();
    if (rect.top < 0 || rect.bottom > innerHeight) {
      tool.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
    }
  }

  function formatDuration(seconds) {
    if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`;
    return `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
  }

  function channelLabel(n) {
    return n === 1 ? 'mono' : n === 2 ? 'stereo' : n === 6 ? '5.1' : n === 8 ? '7.1' : `${n} channels`;
  }

  function showError(title, message) {
    setState('error');
    $('#err-title').textContent = title;
    $('#err-message').textContent = message;
    $('#err-title').focus({ preventScroll: true });
  }

  const ERROR_TITLES = {
    'no-audio': 'No audio in this file',
    unreadable: 'We could not read this file',
    'decode-failed': 'We could not decode the audio',
    'too-large': 'That file is too large',
    busy: 'The server is busy',
    network: 'The connection dropped'
  };

  function showResult(result, displayName) {
    lastResult = result;
    setState('done');

    const word = $('#res-word');
    const outcomes = {
      fix: 'Fixed',
      preserve: 'Left as it is',
      silent: 'Nothing to fix'
    };
    word.textContent = outcomes[result.outcome] || 'Done';
    if (result.outcome === 'fix') word.dataset.tone = 'fixed';
    else delete word.dataset.tone;

    const f = result.file;
    const fileLine = `${displayName}, ${formatDuration(f.durationSeconds)}, ${f.codec.toUpperCase()}, ${channelLabel(f.channels)}`;
    $('#res-file').textContent = fileLine;
    $('#res-file').title = fileLine;
    $('#res-reason').textContent = result.reason;

    const note = $('#res-note');
    const notes = [];
    if (result.note) notes.push(result.note);
    if (result.outcome === 'preserve') {
      notes.push('Your original audio is copied unchanged into an MKA file, so nothing is lost.');
    }
    note.textContent = notes.join(' ');
    note.hidden = notes.length === 0;

    const view = $('#res-view');
    view.hidden = result.outcome !== 'fix';
    $('#view-before').checked = true;
    renderLevels($('#res-levels'), result, 'before');

    const primary = $('#dl-primary');
    const secondary = $('#dl-secondary');
    const actions = $('#res-actions');
    actions.hidden = false;
    secondary.hidden = true;
    if (result.outcome === 'fix') {
      primary.textContent = 'Download fixed audio';
      primary.href = `/api/download/${result.id}/fixed`;
      secondary.textContent = 'Download original audio';
      secondary.href = `/api/download/${result.id}/original`;
      secondary.hidden = false;
    } else if (result.outcome === 'preserve') {
      primary.textContent = 'Download original audio';
      primary.href = `/api/download/${result.id}/original`;
    } else {
      actions.hidden = true;
    }

    $('#res-word').focus({ preventScroll: true });
  }

  function analyze(file, displayName) {
    if (!file) return;
    if (file.size === 0) {
      showError('That file is empty', 'The file has no data. Choose a different file.');
      return;
    }
    if (file.size > MAX_BYTES) {
      showError(ERROR_TITLES['too-large'], 'Files can be up to 250 MB. Choose a smaller file, or trim it first.');
      return;
    }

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
      showError(ERROR_TITLES[code] || 'That did not work', xhr.status === 422 ? `${message} Try a different file.` : message);
    };
    xhr.onerror = () => showError(ERROR_TITLES.network, 'Check your connection and try again.');
    xhr.send(file);
  }

  async function runSample(name) {
    scrollToTool();
    setState('working');
    $('#work-name').textContent = SAMPLE_LABELS[name] || name;
    $('#work-status').textContent = 'Loading the sample';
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

  $$('[data-pick]').forEach((button) => button.addEventListener('click', () => {
    if (tool.dataset.state !== 'idle') reset();
    scrollToTool();
    fileInput.click();
  }));

  $$('[data-sample]').forEach((button) => button.addEventListener('click', () => runSample(button.dataset.sample)));
  $$('[data-reset]').forEach((button) => button.addEventListener('click', reset));

  $$('input[name="view"]').forEach((radio) => radio.addEventListener('change', () => {
    if (lastResult) renderLevels($('#res-levels'), lastResult, radio.value);
  }));

  // Drag and drop. A file dropped outside the zone must not navigate the page away.
  window.addEventListener('dragover', (event) => event.preventDefault());
  window.addEventListener('drop', (event) => event.preventDefault());
  ['dragenter', 'dragover'].forEach((type) => drop.addEventListener(type, (event) => {
    event.preventDefault();
    drop.dataset.drag = '';
  }));
  ['dragleave', 'dragend'].forEach((type) => drop.addEventListener(type, () => { delete drop.dataset.drag; }));
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    delete drop.dataset.drag;
    const file = event.dataTransfer && event.dataTransfer.files[0];
    if (file) analyze(file, file.name);
  });

  // ------------------------------------------------- how it decides (tabs)

  $$('[data-switch]').forEach((root) => {
    const tabs = $$('[role="tab"]', root);
    const select = (tab, focus) => {
      tabs.forEach((t) => {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        $(`#${t.getAttribute('aria-controls')}`).hidden = !on;
      });
      if (focus) tab.focus();
    };
    tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => select(tab, false));
      tab.addEventListener('keydown', (event) => {
        const keys = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 };
        if (!(event.key in keys)) return;
        event.preventDefault();
        select(tabs[(keys[event.key] + tabs.length) % tabs.length], true);
      });
    });
    select(tabs.find((t) => t.getAttribute('aria-selected') === 'true') || tabs[0], false);
  });

  // -------------------------------- sample levels: the tool's real analysis

  fetch('/samples/analysis.json')
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error('missing'))))
    .then((data) => {
      const targets = {
        before: [data.fixed, 'before'],
        after: [data.fixed, 'after'],
        kept: [data.preserved, 'before']
      };
      $$('[data-levels]').forEach((el) => {
        const [analysis, view] = targets[el.dataset.levels] || [];
        if (analysis) renderLevels(el, analysis, view);
      });
    })
    .catch(() => { /* the sections still read without the bars */ });

  setState('idle');
})();
