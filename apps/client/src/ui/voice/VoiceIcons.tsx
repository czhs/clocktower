// Pixel-art microphone and speaker icons (mic / speaker toggles): drawn cell by cell on a small grid with crisp
// edges, like the stripe arrow, so they match the town's pixel art at any integer scale. "Off" greys the icon and
// crosses it with a red bar, the way call apps show a switched-off mic or speaker.

/** '#' = icon pixel. 8 × 12. */
const MIC = [
  '..####..',
  '.######.',
  '.######.',
  '.######.',
  '.######.',
  '..####..',
  '#......#',
  '#......#',
  '.#....#.',
  '..####..',
  '...##...',
  '.######.',
];

/** 11 × 9: the speaker cone and two sound waves. */
const SPEAKER = [
  '.....#.....',
  '....##..#..',
  '...###...#.',
  '######.#.#.',
  '######.#.#.',
  '######.#.#.',
  '...###...#.',
  '....##..#..',
  '.....#.....',
];

function cells(rows: string[]): string {
  let d = '';
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) if (row[x] === '#') d += `M${x} ${y}h1v1h-1z`;
  });
  return d;
}

/** A 1-cell-wide diagonal from the top-left to the bottom-right corner, as pixel cells. */
function slash(w: number, h: number): string {
  let d = '';
  const n = Math.max(w, h);
  for (let i = 0; i < n; i++) {
    const x = Math.round((i * (w - 1)) / (n - 1));
    const y = Math.round((i * (h - 1)) / (n - 1));
    d += `M${x} ${y}h1v1h-1z`;
  }
  return d;
}

const PATHS = {
  mic: { w: MIC[0]!.length, h: MIC.length, d: cells(MIC) },
  speaker: { w: SPEAKER[0]!.length, h: SPEAKER.length, d: cells(SPEAKER) },
};

/**
 * `on` draws the icon in the current text colour; off draws it muted with a red bar across. `scale` = CSS px per
 * art pixel (keep it an integer so the pixels stay square).
 */
export function VoiceIcon({ kind, on, scale = 2, class: cls }: { kind: 'mic' | 'speaker'; on: boolean; scale?: number; class?: string }) {
  const p = PATHS[kind];
  // one spare cell on each side, so the bar's dark edge is not clipped
  const w = p.w + 2;
  const h = p.h + 2;
  return (
    <svg
      class={`ctv-vicon ctv-vicon-${kind} ${on ? 'on' : 'off'}${cls ? ` ${cls}` : ''}`}
      viewBox={`-1 -1 ${w} ${h}`}
      width={w * scale}
      height={h * scale}
      shape-rendering="crispEdges"
      aria-hidden="true"
    >
      <path d={p.d} fill="currentColor" />
      {!on && (
        <>
          {/* dark edge one cell to the right, so the bar reads over the icon */}
          <path d={slash(p.w, p.h)} transform="translate(1 0)" fill="#1e1608" />
          <path d={slash(p.w, p.h)} fill="var(--danger, #e06450)" />
        </>
      )}
    </svg>
  );
}
