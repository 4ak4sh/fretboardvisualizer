const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const NUM_FRETS = 18;
const INLAY_FRETS = [3, 5, 7, 9, 15, 17];
const DOUBLE_INLAY_FRETS = [12];
const STORAGE_KEY = 'guitar_visualizer_state_v1';

const TUNINGS = {
    standard: { label: 'Standard', midi: [40, 45, 50, 55, 59, 64], names: ['E', 'A', 'D', 'G', 'B', 'E'] },
    dropD:    { label: 'Drop D',   midi: [38, 45, 50, 55, 59, 64], names: ['D', 'A', 'D', 'G', 'B', 'E'] },
    halfStep: { label: 'Eb',       midi: [39, 44, 49, 54, 58, 63], names: ['Eb', 'Ab', 'Db', 'Gb', 'Bb', 'Eb'] },
    dadgad:   { label: 'DADGAD',   midi: [38, 45, 50, 55, 57, 62], names: ['D', 'A', 'D', 'G', 'A', 'D'] },
    openG:    { label: 'Open G',   midi: [38, 43, 50, 55, 59, 62], names: ['D', 'G', 'D', 'G', 'B', 'D'] },
};

const INTERVAL_LABELS = {
    0: '1', 1: 'b2', 2: '2', 3: 'b3', 4: '3', 5: '4',
    6: 'b5', 7: '5', 8: 'b6', 9: '6', 10: 'b7', 11: '7'
};

const SCALES = {
    'Major': [0, 2, 4, 5, 7, 9, 11],
    'Minor': [0, 2, 3, 5, 7, 8, 10],
    'Major Pentatonic': [0, 2, 4, 7, 9],
    'Minor Pentatonic': [0, 3, 5, 7, 10],
    'Blues': [0, 3, 5, 6, 7, 10],
    'Dorian': [0, 2, 3, 5, 7, 9, 10],
    'Phrygian': [0, 1, 3, 5, 7, 8, 10],
    'Lydian': [0, 2, 4, 6, 7, 9, 11],
    'Mixolydian': [0, 2, 4, 5, 7, 9, 10],
    'Locrian': [0, 1, 3, 5, 6, 8, 10],
    'Harmonic Minor': [0, 2, 3, 5, 7, 8, 11],
    'Melodic Minor': [0, 2, 3, 5, 7, 9, 11],
};

const CHORDS = {
    'Major': [0, 4, 7],
    'Minor': [0, 3, 7],
    '7': [0, 4, 7, 10],
    'Maj7': [0, 4, 7, 11],
    'm7': [0, 3, 7, 10],
    'dim': [0, 3, 6],
    'aug': [0, 4, 8],
    'sus2': [0, 2, 7],
    'sus4': [0, 5, 7],
    'add9': [0, 2, 4, 7],
    '5 (Power)': [0, 7],
};

const CAGED_OFFSETS = {
    'C': [0, 3],
    'A': [2, 6],
    'G': [5, 9],
    'E': [7, 11],
    'D': [10, 14]
};

// Web Audio API Synthesizer & Metronome
let audioCtx = null;
let metroTimer = null;
let metroBeat = 0;

function ensureAudioCtx() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
}

function midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
}

// Plucked-string synthesis (Karplus-Strong): a burst of noise circulates in a
// delay line one period long and loses its brightness as it rings, like a real string.
const stringCache = new Map();
let guitarBus = null;

function makeStringBuffer(midi) {
    if (stringCache.has(midi)) return stringCache.get(midi);
    const sr = audioCtx.sampleRate;
    const freq = midiToFreq(midi);
    const period = Math.max(2, Math.floor(sr / freq - 0.5));
    const buffer = audioCtx.createBuffer(1, Math.floor(sr * 3), sr);
    const out = buffer.getChannelData(0);

    // The pluck: softened noise, shaped as if picked about 1/7 along the string
    const noise = new Float32Array(period);
    let last = 0;
    for (let i = 0; i < period; i++) {
        last += 0.55 * (Math.random() * 2 - 1 - last);
        noise[i] = last;
    }
    const pick = Math.max(1, Math.round(period * 0.14));
    let mean = 0;
    for (let i = 0; i < period; i++) {
        out[i] = noise[i] - noise[(i + period - pick) % period];
        mean += out[i] / period;
    }
    for (let i = 0; i < period; i++) out[i] -= mean;

    // Low strings ring longer than high ones
    const ringSeconds = Math.min(5, Math.max(1.5, 5 - (midi - 40) * 0.08));
    const loss = Math.pow(0.001, 1 / (ringSeconds * freq));
    for (let i = period; i < out.length; i++) {
        out[i] = loss * 0.5 * (out[i - period] + (i > period ? out[i - period - 1] : 0));
    }

    let peak = 0;
    for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
    for (let i = 0; i < out.length; i++) out[i] /= peak || 1;

    // Playback rate corrects the rounding of the period, so the note stays in tune
    const note = { buffer, rate: freq * (period + 0.5) / sr };
    stringCache.set(midi, note);
    return note;
}

// Shared "guitar body": wooden resonances, softened top end and a limiter for strums
function getGuitarBus() {
    if (guitarBus) return guitarBus;
    const filter = (type, freq, q, gain) => {
        const f = audioCtx.createBiquadFilter();
        f.type = type;
        f.frequency.value = freq;
        f.Q.value = q;
        f.gain.value = gain;
        return f;
    };
    const chain = [
        filter('highpass', 70, 0.7, 0),
        filter('peaking', 110, 2, 5),
        filter('peaking', 220, 2, 3),
        filter('peaking', 2500, 1, 2),
        filter('lowpass', 5500, 0.6, 0),
        audioCtx.createDynamicsCompressor()
    ];
    chain.forEach((node, i) => node.connect(chain[i + 1] || audioCtx.destination));
    guitarBus = chain[0];
    return guitarBus;
}

function playGuitarNote(midi, delay = 0, duration = 1.6) {
    try {
        ensureAudioCtx();
        const now = audioCtx.currentTime + delay;
        const { buffer, rate } = makeStringBuffer(midi);
        const source = audioCtx.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = rate;

        const gain = audioCtx.createGain();
        gain.gain.setValueAtTime(0.3, now);
        gain.gain.setValueAtTime(0.3, now + duration);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + duration + 0.6);

        source.connect(gain);
        gain.connect(getGuitarBus());
        source.start(now);
        source.stop(now + duration + 0.65);
    } catch (e) {
        console.warn('Audio playback skipped:', e);
    }
}

function playClick(accent = false) {
    try {
        ensureAudioCtx();
        const now = audioCtx.currentTime;
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(accent ? 1100 : 750, now);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.07);
    } catch (_) {}
}

// App State
const state = {
    mode: 'visualizer', // what the neck shows
    activePanel: 'left', // which controls window is open
    activeLayer: 'A',
    displayMode: 'notes',
    cagedShape: 'All',
    tuning: 'standard',
    leftHanded: false,
    horizontal: false,
    showAllNotes: false,
    focusedNotes: new Set(),
    targetNotes: new Set(),
    bpm: 90,

    layerA: { enabled: true, view: 'scale', root: 4, type: 'Major', customIntervals: null },
    layerB: { enabled: false, view: 'chord', root: 4, type: 'Major', customIntervals: null },

    analyzerStrings: ['X', 3, 2, 0, 1, 0],
    progressions: [],
    customScales: [],
};

function saveState() {
    try {
        const payload = {
            ...state,
            focusedNotes: Array.from(state.focusedNotes),
            targetNotes: Array.from(state.targetNotes),
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (_) {}
}

function loadState() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        Object.assign(state, parsed, {
            focusedNotes: new Set(parsed.focusedNotes || []),
            targetNotes: new Set(parsed.targetNotes || []),
        });
        if (!parsed.mode) state.mode = parsed.activePanel === 'right' ? 'analyzer' : 'visualizer';
    } catch (_) {}
}

function showToast(msg) {
    const toast = document.getElementById('toast');
    toast.textContent = msg;
    toast.classList.remove('opacity-0');
    toast.classList.add('opacity-100');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
        toast.classList.remove('opacity-100');
        toast.classList.add('opacity-0');
    }, 2200);
}

function esc(value) {
    return String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

function getTuning() {
    return TUNINGS[state.tuning] || TUNINGS.standard;
}

function getLayerIntervals(layer) {
    if (!layer.enabled) return [];
    if (layer.customIntervals) return layer.customIntervals;
    return layer.view === 'scale' ? (SCALES[layer.type] || []) : (CHORDS[layer.type] || []);
}

function getCagedRange(shape, rootNoteIdx) {
    if (shape === 'All') return [0, NUM_FRETS];
    const [startOff, endOff] = CAGED_OFFSETS[shape];
    const shift = rootNoteIdx; // CAGED_OFFSETS are relative to C
    let s = (startOff + shift) % 12;
    let e = s + (endOff - startOff);
    if (e > NUM_FRETS) {
        s = Math.max(0, s - 12);
        e = s + (endOff - startOff);
    }
    return [s, Math.min(NUM_FRETS, e)];
}

function getNoteAt(stringIdx, fret) {
    const midi = getTuning().midi[stringIdx] + fret;
    return { midi, noteIdx: midi % 12, name: NOTES[midi % 12] };
}

function analyzeCurrentVoicing() {
    const noteSet = new Set();
    let bassNoteIdx = null;
    let mutedCount = 0;
    let bassMidi = Infinity;

    for (let s = 0; s < 6; s++) {
        const val = state.analyzerStrings[s];
        if (val === 'X') { mutedCount++; continue; }
        if (typeof val === 'number') {
            const info = getNoteAt(s, val);
            noteSet.add(info.noteIdx);
            if (info.midi < bassMidi) { bassMidi = info.midi; bassNoteIdx = info.noteIdx; }
        }
    }

    const uniqueNotes = Array.from(noteSet);
    if (uniqueNotes.length === 0) {
        return { primary: 'No Chord', notesText: 'Click frets to build', matches: [], companions: [], mutedCount, rootIdx: null };
    }

    const candidates = [];
    for (const root of uniqueNotes) {
        const intervals = uniqueNotes.map(n => (n - root + 12) % 12).sort((a, b) => a - b);
        const key = intervals.join(',');
        for (const [chordName, chordIntervals] of Object.entries(CHORDS)) {
            const cKey = [...chordIntervals].sort((a, b) => a - b).join(',');
            if (key === cKey) {
                const isRootBass = (root === bassNoteIdx);
                const label = `${NOTES[root]} ${chordName === '5 (Power)' ? 'Power Chord' : chordName}${!isRootBass && bassNoteIdx !== null ? '/' + NOTES[bassNoteIdx] : ''}`;
                candidates.push({ label, score: isRootBass ? 10 : 5, rootIdx: root, isMinor: chordName.includes('Minor') || chordName === 'm7' });
            }
        }
    }

    candidates.sort((a, b) => b.score - a.score);
    const noteNamesStr = uniqueNotes.map(n => NOTES[n]).join('  ');
    let primary = candidates.length > 0 ? candidates[0].label : 'Custom Voicing';
    let matches = candidates.slice(1).map(c => c.label);
    let rootIdx = candidates.length > 0 ? candidates[0].rootIdx : bassNoteIdx;

    if (/ (Major|Minor)(\/|$)/.test(primary)) {
        const pName = `${NOTES[rootIdx]} Power Chord`;
        if (!matches.includes(pName)) matches.push(pName);
    }

    const companions = [];
    if (rootIdx !== null) {
        const isMin = candidates[0]?.isMinor;
        const degs = isMin ? [[3, ''], [5, 'm'], [7, 'm'], [8, ''], [10, '']] : [[2, 'm'], [4, 'm'], [5, ''], [7, ''], [9, 'm']];
        for (const [off, q] of degs) companions.push(`${NOTES[(rootIdx + off) % 12]}${q}`);
    }

    return { primary, notesText: noteNamesStr, matches, companions, mutedCount, rootIdx };
}

function renderControls() {
    const activeObj = state.activeLayer === 'A' ? state.layerA : state.layerB;
    const tuning = getTuning();

    const sub = document.getElementById('headerSubtitle');
    if (state.mode === 'analyzer') {
        sub.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-accentCyan"></span> Chord Analyzer · ${tuning.label}`;
    } else {
        const laText = state.layerA.enabled ? `${NOTES[state.layerA.root]} ${esc(state.layerA.type)}` : 'Empty';
        sub.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-accentCyan"></span> ${laText}${state.layerB.enabled ? ` <span class="text-slate-600">+</span> <span class="w-1.5 h-1.5 rounded-full bg-accentPink"></span> ${NOTES[state.layerB.root]} ${esc(state.layerB.type)}` : ''} · ${tuning.label}`;
    }

    const layerABtn = document.getElementById('layerABtn');
    const layerBBtn = document.getElementById('layerBBtn');
    layerABtn.className = `flex items-center justify-between px-3 py-2 rounded-xl border cursor-pointer transition ${state.activeLayer === 'A' ? 'bg-accentCyan/10 border-accentCyan/50' : 'bg-bgCard border-slate-800 hover:border-accentCyan/40'}`;
    layerBBtn.className = `flex items-center justify-between px-3 py-2 rounded-xl border cursor-pointer transition ${state.activeLayer === 'B' ? 'bg-accentPink/10 border-accentPink/50' : 'bg-bgCard border-slate-800 hover:border-accentPink/40'}`;

    document.getElementById('layerASummary').textContent = state.layerA.enabled ? (state.layerA.customIntervals ? state.layerA.type : `${NOTES[state.layerA.root]} ${state.layerA.type} ${state.layerA.view === 'scale' ? 'Scale' : 'Chord'}`) : 'Empty';
    document.getElementById('layerBSummary').textContent = state.layerB.enabled ? (state.layerB.customIntervals ? state.layerB.type : `${NOTES[state.layerB.root]} ${state.layerB.type} ${state.layerB.view === 'scale' ? 'Scale' : 'Chord'}`) : 'Empty';

    layerABtn.classList.toggle('layer-empty', !state.layerA.enabled);
    layerBBtn.classList.toggle('layer-empty', !state.layerB.enabled);

    document.getElementById('viewScaleBtn').className = `py-1.5 rounded-lg font-medium transition ${activeObj.view === 'scale' ? 'bg-slate-700/80 text-white' : 'text-slate-400 hover:text-slate-200'}`;
    document.getElementById('viewChordBtn').className = `py-1.5 rounded-lg font-medium transition ${activeObj.view === 'chord' ? 'bg-slate-700/80 text-white' : 'text-slate-400 hover:text-slate-200'}`;
    document.getElementById('scaleTypeSection').classList.toggle('hidden', activeObj.view !== 'scale');
    document.getElementById('chordTypeSection').classList.toggle('hidden', activeObj.view !== 'chord');

    document.getElementById('posAllBtn').className = `w-full py-1.5 mb-1.5 rounded-lg font-medium border transition ${state.cagedShape === 'All' ? 'bg-accentCyan/15 border-accentCyan/50 text-accentCyan' : 'bg-bgCard border-slate-800 text-slate-400 hover:text-white'}`;
    const cagedGrid = document.getElementById('cagedGrid');
    cagedGrid.innerHTML = ['C', 'A', 'G', 'E', 'D'].map(shape => `
        <button data-caged="${shape}" class="py-1.5 rounded-lg font-semibold border transition ${state.cagedShape === shape ? 'bg-accentCyan/20 border-accentCyan/60 text-accentCyan' : 'bg-bgCard border-slate-800 text-slate-400 hover:text-white'}">${shape}</button>
    `).join('');
    cagedGrid.querySelectorAll('button').forEach(btn => {
        btn.onclick = () => { state.cagedShape = btn.dataset.caged; renderAll(); };
    });

    document.querySelectorAll('.display-btn').forEach(btn => {
        const isActive = btn.dataset.display === state.displayMode;
        btn.className = `display-btn py-1.5 rounded-lg font-medium transition ${isActive ? 'bg-slate-700/80 text-white' : 'text-slate-400 hover:text-slate-200'}`;
    });

    // Fretboard Focus controls
    const allBtn = document.getElementById('allNotesBtn');
    const allBadge = document.getElementById('allNotesBadge');
    const allOn = state.showAllNotes && state.focusedNotes.size === 0;
    allBtn.className = `w-full flex items-center justify-between px-3 py-2 rounded-xl border transition ${allOn ? 'bg-accentCyan/15 border-accentCyan/50 text-accentCyan' : 'bg-bgCard border-slate-800 text-slate-200'}`;
    allBadge.textContent = allOn ? 'On' : 'Off';

    const focusGrid = document.getElementById('focusNotesGrid');
    focusGrid.innerHTML = NOTES.map(n => {
        const active = state.focusedNotes.has(n);
        return `<button data-focus-note="${n}" class="py-1 rounded-lg font-medium border text-[11px] transition ${active ? 'bg-accentCyan/20 border-accentCyan text-accentCyan' : 'bg-bgCard border-slate-800 text-slate-400 hover:text-white'}">${n}</button>`;
    }).join('');
    focusGrid.querySelectorAll('button').forEach(btn => {
        btn.onclick = () => {
            const n = btn.dataset.focusNote;
            if (state.focusedNotes.has(n)) state.focusedNotes.delete(n);
            else state.focusedNotes.add(n);
            renderAll();
        };
    });
    document.getElementById('focusCountLabel').textContent = `${state.focusedNotes.size} selected`;

    // Root Note Grid
    document.getElementById('currentRootBadge').textContent = activeObj.enabled ? NOTES[activeObj.root] : 'None';
    const accentClass = state.activeLayer === 'A'
        ? 'bg-accentCyan/20 border-accentCyan/60 text-accentCyan'
        : 'bg-accentPink/20 border-accentPink/60 text-accentPink';
    const rootGrid = document.getElementById('rootNoteGrid');
    rootGrid.innerHTML = NOTES.map((n, i) => `
        <button data-root="${i}" class="py-1.5 rounded-lg font-medium border transition ${activeObj.enabled && activeObj.root === i ? accentClass : 'bg-bgCard border-slate-800 text-slate-300 hover:border-slate-600'}">${n}</button>
    `).join('');
    rootGrid.querySelectorAll('button').forEach(btn => {
        btn.onclick = () => {
            activeObj.root = parseInt(btn.dataset.root);
            activeObj.enabled = true;
            activeObj.customIntervals = null;
            renderAll();
        };
    });

    // Scale / Chord lists
    const scaleList = document.getElementById('scaleTypeList');
    scaleList.innerHTML = Object.keys(SCALES).map(name => `
        <button data-scale="${name}" class="w-full flex items-center justify-between px-3 py-1.5 rounded-lg border text-left transition ${activeObj.enabled && activeObj.view === 'scale' && activeObj.type === name && !activeObj.customIntervals ? accentClass : 'bg-bgCard border-slate-800/80 text-slate-300 hover:border-slate-600'}">
            <span>${name}</span>
            ${activeObj.enabled && activeObj.view === 'scale' && activeObj.type === name && !activeObj.customIntervals ? '<span class="text-[10px]">●</span>' : ''}
        </button>
    `).join('');
    scaleList.querySelectorAll('button').forEach(btn => {
        btn.onclick = () => {
            activeObj.view = 'scale';
            activeObj.type = btn.dataset.scale;
            activeObj.enabled = true;
            activeObj.customIntervals = null;
            renderAll();
        };
    });

    const chordList = document.getElementById('chordTypeList');
    chordList.innerHTML = Object.keys(CHORDS).map(name => `
        <button data-chord="${name}" class="px-2.5 py-1.5 rounded-lg border text-center transition ${activeObj.enabled && activeObj.view === 'chord' && activeObj.type === name ? accentClass : 'bg-bgCard border-slate-800/80 text-slate-300 hover:border-slate-600'}">${name}</button>
    `).join('');
    chordList.querySelectorAll('button').forEach(btn => {
        btn.onclick = () => {
            activeObj.view = 'chord';
            activeObj.type = btn.dataset.chord;
            activeObj.enabled = true;
            activeObj.customIntervals = null;
            renderAll();
        };
    });

    // Target Notes
    const targetGrid = document.getElementById('targetNotesGrid');
    targetGrid.innerHTML = NOTES.map((n, i) => {
        const isT = state.targetNotes.has(i);
        return `<button data-target="${i}" class="py-1 rounded-lg font-medium border text-[11px] transition ${isT ? 'bg-accentGold/20 border-accentGold text-accentGold glow-gold' : 'bg-bgCard border-slate-800 text-slate-400 hover:text-slate-200'}">${n}</button>`;
    }).join('');
    targetGrid.querySelectorAll('button').forEach(btn => {
        btn.onclick = () => {
            const idx = parseInt(btn.dataset.target);
            if (state.targetNotes.has(idx)) state.targetNotes.delete(idx);
            else state.targetNotes.add(idx);
            renderAll();
        };
    });

    document.getElementById('tuningSelect').value = state.tuning;
    document.getElementById('leftHandedState').textContent = state.leftHanded ? 'On' : 'Off';
    document.getElementById('bpmInput').value = state.bpm;

    // Saved Custom Scales
    const customBox = document.getElementById('savedCustomScalesBox');
    const customList = document.getElementById('customScalesList');
    if (state.customScales.length > 0) {
        customBox.classList.remove('hidden');
        customList.innerHTML = state.customScales.map((cs, idx) => `
            <button data-cs="${idx}" class="w-full px-3 py-1.5 rounded-lg bg-bgCard border border-slate-700 hover:border-accentCyan/50 text-left text-slate-200 flex justify-between items-center">
                <span>${esc(cs.name)}</span>
                <span class="text-[10px] text-accentCyan">Load</span>
            </button>
        `).join('');
        customList.querySelectorAll('button').forEach(btn => {
            btn.onclick = () => {
                const cs = state.customScales[parseInt(btn.dataset.cs)];
                state.layerA.enabled = true;
                state.layerA.view = 'scale';
                state.layerA.root = cs.root;
                state.layerA.type = cs.name;
                state.layerA.customIntervals = cs.intervals;
                state.mode = 'visualizer';
                state.activePanel = 'left';
                updatePanelVisibility();
                renderAll();
            };
        });
    } else {
        customBox.classList.add('hidden');
    }
}

function renderFretboard() {
    const isAnalyzer = (state.mode === 'analyzer');
    const section = document.getElementById('fretboardSection');
    section.classList.toggle('horizontal', state.horizontal);
    section.classList.toggle('lefty', state.leftHanded);
    document.getElementById('rotateBtn').setAttribute('aria-pressed', state.horizontal);

    const tuning = getTuning();
    const stringOrder = state.leftHanded ? [5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5];
    const intervalsA = getLayerIntervals(state.layerA);
    const intervalsB = getLayerIntervals(state.layerB);
    const notesA = new Set(intervalsA.map(i => (state.layerA.root + i) % 12));
    const notesB = new Set(intervalsB.map(i => (state.layerB.root + i) % 12));
    const [cagedMin, cagedMax] = getCagedRange(state.cagedShape, state.layerA.root);
    const hasFocus = state.focusedNotes.size > 0;

    // Top Open Strings Header
    const openHeader = document.getElementById('openStringsHeader');
    openHeader.innerHTML = stringOrder.map(sIdx => {
        const name = tuning.names[sIdx];
        if (isAnalyzer) {
            const val = state.analyzerStrings[sIdx];
            const isMuted = (val === 'X');
            const isOpen = (val === 0);
            return `
                <div class="flex justify-center">
                    <button data-nut-string="${sIdx}" class="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold border transition active:scale-90
                        ${isMuted ? 'bg-red-950/60 border-red-500/70 text-red-400' :
                          isOpen ? 'bg-accentCyan/20 border-accentCyan text-accentCyan glow-cyan' :
                          'bg-slate-900 border-slate-700 text-slate-400'}">
                        ${isMuted ? 'X' : name}
                    </button>
                </div>`;
        }
        const noteIdx = tuning.midi[sIdx] % 12;
        const shown = (!hasFocus || state.focusedNotes.has(NOTES[noteIdx])) && (state.cagedShape === 'All' || cagedMin === 0);
        const inA = shown && notesA.has(noteIdx);
        const inB = shown && notesB.has(noteIdx);
        const isRootA = inA && (noteIdx === state.layerA.root);
        // Same size and outlined look as the Chord Analyzer's open-string circles
        let cls = 'bg-slate-900 border-slate-700 text-slate-400';
        if (inA && inB) cls = 'bg-slate-900 border-t-accentCyan border-l-accentCyan border-b-accentPink border-r-accentPink text-white';
        else if (inA) cls = `bg-accentCyan/20 border-accentCyan text-accentCyan ${isRootA ? 'glow-cyan-root' : 'glow-cyan'}`;
        else if (inB) cls = 'bg-accentPink/20 border-accentPink text-accentPink glow-pink';
        if (shown && state.targetNotes.has(noteIdx)) cls = 'bg-accentGold/20 border-accentGold text-accentGold glow-gold';
        return `<div class="flex justify-center"><button data-open-play="${sIdx}" class="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold border transition active:scale-90 ${cls}">${name}</button></div>`;
    }).join('');

    openHeader.querySelectorAll('[data-nut-string]').forEach(btn => {
        btn.onclick = () => {
            const s = parseInt(btn.dataset.nutString);
            const cur = state.analyzerStrings[s];
            state.analyzerStrings[s] = (cur === 'X' || cur !== 0) ? 0 : 'X';
            if (state.analyzerStrings[s] === 0) playGuitarNote(tuning.midi[s]);
            renderAll();
        };
    });
    openHeader.querySelectorAll('[data-open-play]').forEach(btn => {
        btn.onclick = () => playGuitarNote(tuning.midi[parseInt(btn.dataset.openPlay)]);
    });

    // Fret Numbers on BOTH Left and Right sides
    let numsHtml = `<div class="h-3"></div>`;
    for (let f = 1; f <= NUM_FRETS; f++) {
        const isKeyFret = INLAY_FRETS.includes(f) || DOUBLE_INLAY_FRETS.includes(f);
        numsHtml += `<div class="fret-row flex items-center ${isKeyFret ? 'text-slate-200 font-semibold' : ''}"><span class="fret-num">${f}</span></div>`;
    }
    document.getElementById('fretNumbersLeft').innerHTML = numsHtml;
    document.getElementById('fretNumbersRight').innerHTML = numsHtml;

    // Frets Container
    const fretsCont = document.getElementById('fretsContainer');
    const stringWidths = stringOrder.map(s => [3.2, 2.6, 2.1, 1.6, 1.2, 0.9][s]);
    let html = `<div class="absolute inset-0 grid grid-cols-6 pointer-events-none z-10">`;
    stringWidths.forEach(w => {
        html += `<div class="flex justify-center h-full"><div class="string-wire h-full" style="width:${w}px"></div></div>`;
    });
    html += `</div>`;

    for (let f = 1; f <= NUM_FRETS; f++) {
        const isOutOfBox = !isAnalyzer && state.cagedShape !== 'All' && (f < cagedMin || f > cagedMax);
        html += `<div class="relative fret-row w-full flex items-center ${isOutOfBox ? 'opacity-25' : ''} transition-opacity">`;

        if (INLAY_FRETS.includes(f)) {
            html += `<div class="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-amber-100/20 pointer-events-none"></div>`;
        }
        if (DOUBLE_INLAY_FRETS.includes(f)) {
            html += `
                <div class="absolute left-[33%] top-1/2 -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-amber-100/25 pointer-events-none"></div>
                <div class="absolute left-[67%] top-1/2 -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-amber-100/25 pointer-events-none"></div>`;
        }

        html += `<div class="relative z-20 w-full h-full grid grid-cols-6">`;
        for (const s of stringOrder) {
            const info = getNoteAt(s, f);
            let dotHtml = '';

            if (isAnalyzer) {
                if (state.analyzerStrings[s] === f) {
                    dotHtml = `<div class="w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-accentCyan text-slate-950 font-bold text-[10px] sm:text-[11px] flex items-center justify-center glow-cyan-root">${info.name}</div>`;
                } else {
                    dotHtml = `<div class="w-5 h-5 rounded-full bg-white/0 hover:bg-white/15 transition"></div>`;
                }
            } else {
                const inA = notesA.has(info.noteIdx);
                const inB = notesB.has(info.noteIdx);
                const isTarget = state.targetNotes.has(info.noteIdx);
                const isFocused = state.focusedNotes.has(info.name);
                const showDot = hasFocus ? isFocused : (inA || inB || isTarget || state.showAllNotes);

                if (showDot) {
                    let label = '';
                    if (state.displayMode === 'notes') label = info.name;
                    else if (state.displayMode === 'intervals') {
                        const refRoot = (!inA && inB) ? state.layerB.root : state.layerA.root;
                        label = INTERVAL_LABELS[(info.noteIdx - refRoot + 12) % 12];
                    }

                    let styleCls = 'bg-slate-800/85 text-slate-300 border border-slate-500/40';
                    if (isTarget) styleCls = 'bg-accentGold text-slate-950 glow-gold font-extrabold';
                    else if (inA && inB) styleCls = 'glow-dual text-white font-bold';
                    else if (inA) styleCls = `bg-accentCyan text-slate-950 ${info.noteIdx === state.layerA.root ? 'glow-cyan-root font-extrabold scale-110' : 'glow-cyan font-semibold'}`;
                    else if (inB) styleCls = `bg-accentPink text-white ${info.noteIdx === state.layerB.root ? 'glow-pink-root font-extrabold scale-110' : 'glow-pink font-semibold'}`;

                    const ringCls = isFocused ? 'ring-2 ring-white ring-offset-1 ring-offset-bgDeep' : '';
                    const sizeCls = state.displayMode === 'clean' ? 'w-4 h-4' : 'w-6 h-6 sm:w-7 sm:h-7 text-[10px] sm:text-[11px]';
                    dotHtml = `<div class="${sizeCls} rounded-full flex items-center justify-center transition ${styleCls} ${ringCls}">${label}</div>`;
                } else {
                    dotHtml = `<div class="w-4 h-4 rounded-full hover:bg-white/10 transition"></div>`;
                }
            }

            html += `<button data-s="${s}" data-f="${f}" class="w-full h-full flex items-center justify-center focus:outline-none">${dotHtml}</button>`;
        }
        html += `</div><div class="fret-wire absolute bottom-0 left-0 right-0 h-[3px] z-10 pointer-events-none"></div></div>`;
    }

    fretsCont.innerHTML = html;
    fretsCont.querySelectorAll('button[data-s]').forEach(btn => {
        btn.onclick = () => {
            const s = parseInt(btn.dataset.s);
            const f = parseInt(btn.dataset.f);
            const info = getNoteAt(s, f);
            playGuitarNote(info.midi);
            if (state.mode === 'analyzer') {
                state.analyzerStrings[s] = (state.analyzerStrings[s] === f) ? 'X' : f;
                renderAll();
            }
        };
    });
}

function renderAnalyzerPanel() {
    const res = analyzeCurrentVoicing();
    document.getElementById('mutedCountText').textContent = `${res.mutedCount} string${res.mutedCount === 1 ? '' : 's'} muted`;
    document.getElementById('detectedChordName').textContent = res.primary;
    document.getElementById('detectedChordNotes').textContent = res.notesText;

    const alsoEl = document.getElementById('alsoMatchesList');
    alsoEl.innerHTML = res.matches.length
        ? res.matches.map(m => `<span class="px-2.5 py-1 rounded-lg bg-bgCard border border-slate-700 text-slate-200 text-[11px]">${m}</span>`).join('')
        : `<span class="px-2.5 py-1 rounded-lg bg-bgCard border border-slate-800 text-slate-500 text-[11px]">None</span>`;

    const compEl = document.getElementById('companionsList');
    compEl.innerHTML = res.companions.length
        ? res.companions.map(c => `<span class="px-2.5 py-1 rounded-lg bg-accentCyan/10 border border-accentCyan/30 text-accentCyan text-[11px] font-medium">${c}</span>`).join('')
        : `<span class="text-slate-500 text-[11px]">Build a chord to see companion chords.</span>`;

    const progList = document.getElementById('progressionList');
    const emptyBox = document.getElementById('emptyProgressionBox');
    const playAllBtn = document.getElementById('playProgressionBtn');

    if (state.progressions.length) {
        emptyBox.classList.add('hidden');
        playAllBtn.classList.remove('hidden');
        progList.innerHTML = state.progressions.map((p, i) => `
            <div class="flex items-center justify-between px-3 py-2 rounded-xl bg-bgCard border border-slate-800">
                <span class="font-semibold text-slate-200">${esc(p.name)}</span>
                <div class="flex items-center gap-2">
                    <button data-play-prog="${i}" class="text-accentCyan hover:text-white text-[11px]">Play</button>
                    <button data-del-prog="${i}" class="text-slate-500 hover:text-red-400 text-xs">&times;</button>
                </div>
            </div>`).join('');
        progList.querySelectorAll('[data-play-prog]').forEach(btn => {
            btn.onclick = () => strumVoicing(state.progressions[parseInt(btn.dataset.playProg)].strings);
        });
        progList.querySelectorAll('[data-del-prog]').forEach(btn => {
            btn.onclick = () => { state.progressions.splice(parseInt(btn.dataset.delProg), 1); renderAnalyzerPanel(); saveState(); };
        });
    } else {
        emptyBox.classList.remove('hidden');
        playAllBtn.classList.add('hidden');
        progList.innerHTML = '';
    }
}

function strumVoicing(stringsArr, baseDelay = 0) {
    const tuning = getTuning();
    let step = 0;
    for (let s = 0; s < 6; s++) {
        const val = stringsArr[s];
        if (typeof val === 'number') {
            playGuitarNote(tuning.midi[s] + val, baseDelay + step * 0.045, 2.0);
            step++;
        }
    }
}

function updatePanelVisibility() {
    const leftPanel = document.getElementById('leftPanel');
    const rightPanel = document.getElementById('rightPanel');
    leftPanel.classList.toggle('translate-x-0', state.activePanel === 'left');
    leftPanel.classList.toggle('-translate-x-full', state.activePanel !== 'left');
    rightPanel.classList.toggle('translate-x-0', state.activePanel === 'right');
    rightPanel.classList.toggle('translate-x-full', state.activePanel !== 'right');
    leftPanel.classList.toggle('is-closed', state.activePanel !== 'left');
    rightPanel.classList.toggle('is-closed', state.activePanel !== 'right');
    document.getElementById('toggleLeftTab').classList.toggle('is-active', state.mode === 'visualizer');
    document.getElementById('toggleRightTab').classList.toggle('is-active', state.mode === 'analyzer');
}

function closePanels() {
    state.activePanel = 'none';
    updatePanelVisibility();
    renderAll();
}

const desktopQuery = window.matchMedia('(min-width: 1024px)');

// composedPath() is fixed at click time, so it still works after a re-render removes the clicked button
document.addEventListener('click', (e) => {
    if (state.activePanel === 'none') return;
    const hits = sel => e.composedPath().some(n => n.matches?.(sel));
    if (hits('#rotateBtn, #leftPanel, #rightPanel, #toggleLeftTab, #toggleRightTab, header, #helpModal')) return;
    // Playing or placing notes must not close a panel
    if (hits('button[data-s], [data-nut-string], [data-open-play]')) return;
    closePanels();
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.activePanel !== 'none') closePanels();
});

function renderAll() {
    renderControls();
    renderFretboard();
    renderAnalyzerPanel();
    saveState();
}

// Event Wiring
function openMode(mode, panel) {
    const closing = state.mode === mode && state.activePanel === panel;
    state.mode = mode;
    state.activePanel = closing ? 'none' : panel;
    updatePanelVisibility();
    renderAll();
}
document.getElementById('toggleLeftTab').onclick = () => openMode('visualizer', 'left');
document.getElementById('closeLeftBtn').onclick = closePanels;
document.getElementById('toggleRightTab').onclick = () => openMode('analyzer', 'right');
document.getElementById('closeRightBtn').onclick = closePanels;

document.getElementById('layerABtn').onclick = (e) => { if (e.target.id !== 'clearLayerA') { state.activeLayer = 'A'; renderAll(); } };
document.getElementById('layerBBtn').onclick = (e) => { if (e.target.id !== 'clearLayerB') { state.activeLayer = 'B'; renderAll(); } };
document.getElementById('clearLayerA').onclick = () => { state.layerA.enabled = false; renderAll(); };
document.getElementById('clearLayerB').onclick = () => { state.layerB.enabled = false; renderAll(); };

document.getElementById('clearRootBtn').onclick = () => { const o = state.activeLayer === 'A' ? state.layerA : state.layerB; o.enabled = false; renderAll(); };
document.getElementById('viewScaleBtn').onclick = () => { const o = state.activeLayer === 'A' ? state.layerA : state.layerB; o.view = 'scale'; o.customIntervals = null; if (!SCALES[o.type]) o.type = 'Major'; o.enabled = true; renderAll(); };
document.getElementById('viewChordBtn').onclick = () => { const o = state.activeLayer === 'A' ? state.layerA : state.layerB; o.view = 'chord'; o.customIntervals = null; if (!CHORDS[o.type]) o.type = 'Major'; o.enabled = true; renderAll(); };
document.getElementById('posAllBtn').onclick = () => { state.cagedShape = 'All'; renderAll(); };
document.querySelectorAll('.display-btn').forEach(btn => { btn.onclick = () => { state.displayMode = btn.dataset.display; renderAll(); }; });

document.getElementById('allNotesBtn').onclick = () => {
    state.showAllNotes = state.focusedNotes.size ? true : !state.showAllNotes;
    state.focusedNotes.clear();
    renderAll();
};
document.getElementById('clearFocusBtn').onclick = () => {
    const hadPicks = state.focusedNotes.size > 0;
    state.focusedNotes.clear();
    if (hadPicks) state.showAllNotes = true;
    renderAll();
};
document.getElementById('clearTargetsBtn').onclick = () => { state.targetNotes.clear(); renderAll(); };

document.getElementById('tuningSelect').onchange = (e) => { state.tuning = e.target.value; renderAll(); };
document.getElementById('leftHandedBtn').onclick = () => { state.leftHanded = !state.leftHanded; renderAll(); };

// Metronome
document.getElementById('bpmInput').onchange = (e) => {
    state.bpm = Math.min(240, Math.max(40, parseInt(e.target.value, 10) || 90));
    e.target.value = state.bpm;
    if (metroTimer) {
        clearInterval(metroTimer);
        startMetronome();
    }
    saveState();
};
function startMetronome() {
    const dot = document.getElementById('metroBeatDot');
    metroBeat = 0;
    const tick = () => {
        const accent = (metroBeat % 4 === 0);
        playClick(accent);
        dot.className = `w-2 h-2 rounded-full ${accent ? 'bg-accentCyan' : 'bg-accentGold'}`;
        setTimeout(() => { dot.className = 'w-2 h-2 rounded-full bg-slate-600'; }, 110);
        metroBeat++;
    };
    tick();
    metroTimer = setInterval(tick, (60 / state.bpm) * 1000);
}
document.getElementById('metronomeToggleBtn').onclick = () => {
    if (metroTimer) {
        clearInterval(metroTimer);
        metroTimer = null;
        document.getElementById('metroBeatDot').className = 'w-2 h-2 rounded-full bg-slate-600';
        showToast('Metronome stopped');
    } else {
        startMetronome();
        showToast(`Metronome started (${state.bpm} BPM)`);
    }
};

// Analyzer & Export/Import
document.getElementById('strumAnalyzerBtn').onclick = () => strumVoicing(state.analyzerStrings);
document.getElementById('headerStrumBtn').onclick = () => {
    if (state.mode === 'analyzer') strumVoicing(state.analyzerStrings);
    else {
        const ints = getLayerIntervals(state.layerA);
        const baseMidi = 40 + (state.layerA.root - 4 + 12) % 12;
        ints.slice(0, 8).forEach((deg, idx) => playGuitarNote(baseMidi + deg, idx * 0.14, 1.3));
    }
};
document.getElementById('clearMutesBtn').onclick = () => { state.analyzerStrings = state.analyzerStrings.map(v => v === 'X' ? 0 : v); renderAll(); };
document.getElementById('clearAnalyzerBtn').onclick = () => { state.analyzerStrings = ['X', 'X', 'X', 'X', 'X', 'X']; renderAll(); };
document.getElementById('addChordBtn').onclick = () => {
    const res = analyzeCurrentVoicing();
    if (res.primary === 'No Chord') { showToast('Place at least one note first.'); return; }
    state.progressions.push({ name: res.primary, strings: [...state.analyzerStrings] });
    showToast(`Added "${res.primary}"`);
    renderAll();
};
document.getElementById('playProgressionBtn').onclick = () => state.progressions.forEach((p, idx) => strumVoicing(p.strings, idx * 1.15));

document.getElementById('saveCustomScaleBtn').onclick = () => {
    const input = document.getElementById('customScaleNameInput');
    const name = input.value.trim();
    const res = analyzeCurrentVoicing();
    if (!name || res.rootIdx === null) { showToast('Enter a name and place notes first.'); return; }
    const noteSet = new Set();
    for (let s = 0; s < 6; s++) if (typeof state.analyzerStrings[s] === 'number') noteSet.add(getNoteAt(s, state.analyzerStrings[s]).noteIdx);
    state.customScales.push({ name, root: res.rootIdx, intervals: Array.from(noteSet).map(n => (n - res.rootIdx + 12) % 12).sort((a, b) => a - b) });
    input.value = '';
    showToast(`Saved "${name}"`);
    renderAll();
};

document.getElementById('exportJsonBtn').onclick = () => {
    const data = JSON.stringify({ ...state, focusedNotes: [...state.focusedNotes], targetNotes: [...state.targetNotes] }, null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'guitar-visualizer-backup.json';
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('Exported JSON backup');
};

document.getElementById('importJsonInput').onchange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
        try {
            const parsed = JSON.parse(String(reader.result));
            Object.assign(state, parsed, {
                focusedNotes: new Set(parsed.focusedNotes || []),
                targetNotes: new Set(parsed.targetNotes || []),
            });
            if (!parsed.mode) state.mode = parsed.activePanel === 'right' ? 'analyzer' : 'visualizer';
            updatePanelVisibility();
            renderAll();
            showToast('Imported JSON backup');
        } catch (_) {
            showToast('Invalid JSON file');
        }
    };
    reader.readAsText(file);
    e.target.value = ''; // allow importing the same file again
};

// A CSS rotation doesn't change layout size, so give the holder the swapped dimensions
document.getElementById('rotateBtn').onclick = () => { state.horizontal = !state.horizontal; renderAll(); sizeNeck(); };
function sizeNeck() {
    const holder = document.getElementById('neckHolder');
    const wrap = document.getElementById('neckWrap');
    holder.style.setProperty('--neck-len', `${wrap.offsetHeight}px`); // the neck scrolls inside the holder
    holder.style.height = state.horizontal ? `${wrap.offsetWidth}px` : '';
}
if (window.ResizeObserver) new ResizeObserver(sizeNeck).observe(document.getElementById('neckWrap'));

// Help modal
const helpModal = document.getElementById('helpModal');
document.getElementById('helpBtn').onclick = () => { helpModal.classList.remove('hidden'); helpModal.classList.add('flex'); };
const closeHelp = () => { helpModal.classList.add('hidden'); helpModal.classList.remove('flex'); };
document.getElementById('closeHelpBtn').onclick = closeHelp;
document.getElementById('closeHelpConfirmBtn').onclick = closeHelp;
helpModal.onclick = (e) => { if (e.target === helpModal) closeHelp(); };

loadState();
// Start in the saved mode; phones start with the sheet closed, desktop opens the matching window
state.activePanel = !desktopQuery.matches ? 'none' : (state.mode === 'analyzer' ? 'right' : 'left');
updatePanelVisibility();
renderAll();
// Size the page to the area actually visible; mobile toolbars can cover part of 100vh/100dvh
function fitViewport() {
    const vv = window.visualViewport;
    if (vv && vv.scale > 1.01) return; // ignore pinch-zoom
    document.documentElement.style.setProperty('--app-h', `${Math.round(vv ? vv.height : window.innerHeight)}px`);
}
window.addEventListener('resize', fitViewport);
window.visualViewport?.addEventListener('resize', fitViewport);
fitViewport();

// Phone menu: BPM, Play, Help and Rotate neck live behind the header's ⋯ button
const menuBtn = document.getElementById('menuBtn');
const headerMenu = document.getElementById('headerMenu');
const setMenu = (open) => {
    headerMenu.classList.toggle('open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
};
menuBtn.addEventListener('click', () => setMenu(!headerMenu.classList.contains('open')));
document.addEventListener('click', (e) => { if (!e.target.closest('#menuBtn, #headerMenu')) setMenu(false); });
document.getElementById('helpBtn').addEventListener('click', () => setMenu(false));
document.getElementById('menuRotateBtn').addEventListener('click', () => {
    setMenu(false);
    document.getElementById('rotateBtn').click();
});
