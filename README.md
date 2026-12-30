<div align="center">
  <img src="./assets/logo.svg" alt="Fretzy Logo" width="300">

  <p>
    Fretzy is a browser-based guitar fretboard visualizer and chord analyzer.
    Explore scales and chords across 18 frets, build your own voicings,
    and hear them played back. It works on desktop and mobile, with no build step.
  </p>

  <a href="https://4ak4sh.github.io/fretzy">
  <img src="https://img.shields.io/badge/▶_TRY_IT_NOW-fretzy_on_web-06b6d4?style=for-the-badge" alt="Try Fretzy Now">
</a>

</div>


<br>

## Features

### Visualizer
- **Two layers** to overlay scales and chords: Layer A (cyan) and Layer B (pink). Shared notes are split between both colors.
- **12 scales**, including major, minor, pentatonics, blues, the modes, and harmonic and melodic minor.
- **10 chord types:** major, minor, 7, maj7, m7, dim, aug, sus2, sus4 and add9.
- **CAGED positions** to focus on one area of the neck.
- **Target notes** highlighted in gold.
- **Fretboard focus** to show only the notes you pick.
- **Display modes:** Clean, Notes, or 1 2 3.

### Chord Analyzer
- Tap frets to build a voicing and see its name and notes.
- Mark strings as open or muted.
- Get alternative names and chords that sound good with yours.
- Save chords into a progression.
- Save your own notes as a custom scale.

### Playing and setup
- Plucked-string guitar sound, synthesized in the browser.
- Metronome with adjustable BPM.
- **Tunings:** Standard, Drop D, Half-Step Down, DADGAD and Open G.
- Left-handed mode.
- Upright or rotated neck.
- Export and import your data as JSON.

## Getting started

You can use **Fretzy** directly in your browser without downloading anything at **[4ak4sh.github.io/fretzy](https://4ak4sh.github.io/fretzy)**.

To run it locally instead:

1. Download or clone the project.
2. Keep `index.html`, `app.js`, and `styles.css` in the same folder, with `logo.svg` inside `assets/`.
3. Open `index.html` in a modern browser.

To run a local server instead (useful for testing on your phone over the same Wi-Fi):

```bash
python3 -m http.server 8000
```

Then visit `http://localhost:8000`, or `http://<your-computer-ip>:8000` from your phone.

> An internet connection is needed, because Tailwind CSS loads from a CDN.

## How to use

| To do this | Do this |
|---|---|
| Show a scale or chord | Open **Visualizer**, choose a view, root note and type |
| Compare two | Select **Layer B** and choose a second scale or chord |
| Identify a chord | Open **Analyzer** and tap frets |
| Hear a note | Tap it in Visualizer mode |
| Turn the neck | Use **Rotate neck** |
| Reach BPM, Play, Help and Rotate neck on a phone | Tap the **☰** menu |

## Project structure

```
fretzy/
├── index.html   # Layout and controls
├── app.js       # Music theory, rendering, audio and interactions
├── styles.css   # Fretboard styling and responsive layout
├── assets/
│   └── logo.svg # Header wordmark
└── README.md
```

## Built with

HTML, CSS, vanilla JavaScript, Tailwind CSS and the Web Audio API.
