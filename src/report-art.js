// The two bands share a starting point, then diverge. These are decorative
// curves, not sampled measurements of a run.
export function ribbons() {
  const band = (color, path) => `<g stroke="${color}">${Array.from({ length: 21 },
    (_, i) => `<path d="${path(i * 5)}"/>`).join('')}</g>`;
  return `<svg class="ribbons" viewBox="0 0 480 206" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="fade">
        <stop stop-color="white" stop-opacity="0"/><stop offset=".2" stop-color="white"/>
        <stop offset=".8" stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0"/>
      </linearGradient>
      <mask id="edges"><rect width="480" height="206" fill="url(#fade)"/></mask>
    </defs>
    <g mask="url(#edges)" stroke-width="1.05">
      ${band('currentColor', n => `M0 ${99+n/4} C108 ${95+n} 123 ${8+n/3} 213 ${83+n/4} S355 ${209-n} 480 ${72+n/2}`)}
      ${band('var(--signal)', n => `M0 ${110+n/4} C115 ${74+n} 125 ${222-n/2} 238 ${93+n/3} S375 ${41+n} 480 ${109-n/2}`)}
    </g>
  </svg>`;
}

const icons = {
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  moon: '<path d="M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  right: '<path d="M3 12h18m-6-6 6 6-6 6"/>',
  export: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/>',
  model: '<path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  expand: '<path d="m7 8 5-5 5 5m-10 8 5 5 5-5"/>',
  collapse: '<path d="m7 3 5 5 5-5M7 21l5-5 5 5"/>',
  pass: '<path d="m5 12 4.5 4.5L19 7"/>',
  fail: '<path d="m6 6 12 12M18 6 6 18"/>',
  error: '<path d="M12 5v8m0 4v1"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2"/>',
  list: '<path d="m3 6 2 2 3-4m-5 9 2 2 3-4m3-5h10m-10 7h10M3 20h18"/>',
  diff: '<path d="M6 4v16m-3-3 3 3 3-3m9 3V4m-3 3 3-3 3 3"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8m-8 4h6"/>'
};
export const icon = name => `<svg class="i i-${name}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
