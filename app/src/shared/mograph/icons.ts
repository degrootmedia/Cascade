/**
 * Built-in line icons for `icon` elements (explainer videos). Each is a few SVG
 * paths on a 24x24 grid, stroked in the element's color. The `draw` property
 * reveals the strokes (every path has pathLength 1).
 */
export const ICONS: Record<string, string[]> = {
  check: ["M4 12.5 L9.5 18 L20 6.5"],
  x: ["M6 6 L18 18", "M18 6 L6 18"],
  plus: ["M12 5 V19", "M5 12 H19"],
  "arrow-right": ["M4 12 H20", "M14 6 L20 12 L14 18"],
  "arrow-left": ["M20 12 H4", "M10 6 L4 12 L10 18"],
  "arrow-up": ["M12 20 V4", "M6 10 L12 4 L18 10"],
  "arrow-down": ["M12 4 V20", "M6 14 L12 20 L18 14"],
  user: ["M12 12 a4 4 0 1 0 0 -8 a4 4 0 0 0 0 8 Z", "M4 20 c0 -4 3.6 -6 8 -6 s8 2 8 6"],
  users: ["M9 11 a3.5 3.5 0 1 0 0 -7 a3.5 3.5 0 0 0 0 7 Z", "M2 20 c0 -3.6 3.1 -5.5 7 -5.5 s7 1.9 7 5.5", "M16 4.3 a3.5 3.5 0 0 1 0 6.4", "M18 14.8 c2.4 0.6 4 2.2 4 5.2"],
  gear: ["M12 15.5 a3.5 3.5 0 1 0 0 -7 a3.5 3.5 0 0 0 0 7 Z", "M12 2 V5", "M12 19 V22", "M2 12 H5", "M19 12 H22", "M4.9 4.9 L7 7", "M17 17 L19.1 19.1", "M19.1 4.9 L17 7", "M7 17 L4.9 19.1"],
  star: ["M12 3 L14.8 8.9 L21 9.7 L16.4 14.1 L17.6 20.5 L12 17.4 L6.4 20.5 L7.6 14.1 L3 9.7 L9.2 8.9 Z"],
  heart: ["M12 20 C5 15 3 11.5 3 8.5 C3 5.9 5 4 7.5 4 C9.3 4 10.9 5 12 6.6 C13.1 5 14.7 4 16.5 4 C19 4 21 5.9 21 8.5 C21 11.5 19 15 12 20 Z"],
  bolt: ["M13 2 L4 14 H11 L10 22 L20 9 H13 Z"],
  cloud: ["M7 18 a4.5 4.5 0 0 1 -0.5 -9 a6 6 0 0 1 11.6 1.2 a3.9 3.9 0 0 1 -0.6 7.8 Z"],
  lock: ["M6 11 H18 V20 H6 Z", "M8.5 11 V7.5 a3.5 3.5 0 0 1 7 0 V11"],
  search: ["M10.5 17 a6.5 6.5 0 1 0 0 -13 a6.5 6.5 0 0 0 0 13 Z", "M15.5 15.5 L21 21"],
  chat: ["M4 5 H20 V16 H11 L6 20 V16 H4 Z"],
  chart: ["M4 20 H20", "M7 20 V12", "M12 20 V6", "M17 20 V15"],
  database: ["M4 6 c0 -1.7 3.6 -3 8 -3 s8 1.3 8 3 s-3.6 3 -8 3 s-8 -1.3 -8 -3 Z", "M4 6 V18 c0 1.7 3.6 3 8 3 s8 -1.3 8 -3 V6", "M4 12 c0 1.7 3.6 3 8 3 s8 -1.3 8 -3"],
  globe: ["M12 21 a9 9 0 1 0 0 -18 a9 9 0 0 0 0 18 Z", "M3 12 H21", "M12 3 c3 3 3 15 0 18", "M12 3 c-3 3 -3 15 0 18"],
  clock: ["M12 21 a9 9 0 1 0 0 -18 a9 9 0 0 0 0 18 Z", "M12 7 V12 L15.5 14"],
  play: ["M7 4.5 L19 12 L7 19.5 Z"],
  file: ["M6 3 H14 L19 8 V21 H6 Z", "M14 3 V8 H19"],
  folder: ["M3 6 H10 L12 8.5 H21 V19 H3 Z"],
  mail: ["M3 6 H21 V18 H3 Z", "M3 7 L12 13.5 L21 7"],
  bell: ["M6 17 V11 a6 6 0 0 1 12 0 V17 L20 19 H4 Z", "M10 21 h4"],
  code: ["M8 7 L3 12 L8 17", "M16 7 L21 12 L16 17", "M14 4 L10 20"],
  cpu: ["M7 7 H17 V17 H7 Z", "M10 3 V7", "M14 3 V7", "M10 17 V21", "M14 17 V21", "M3 10 H7", "M3 14 H7", "M17 10 H21", "M17 14 H21"],
  link: ["M10 14 a4 4 0 0 0 5.7 0 l3 -3 a4 4 0 0 0 -5.7 -5.7 l-1.2 1.2", "M14 10 a4 4 0 0 0 -5.7 0 l-3 3 a4 4 0 0 0 5.7 5.7 l1.2 -1.2"],
  download: ["M12 4 V15", "M7 11 L12 16 L17 11", "M4 20 H20"],
  upload: ["M12 16 V5", "M7 9 L12 4 L17 9", "M4 20 H20"],
  rocket: ["M12 3 c4 2.5 6 6 6 10 l-3 3 H9 l-3 -3 c0 -4 2 -7.5 6 -10 Z", "M9 16 L7 21 L12 19 L17 21 L15 16", "M12 11.5 a1.8 1.8 0 1 0 0 -3.6 a1.8 1.8 0 0 0 0 3.6 Z"],
  shield: ["M12 3 L20 6 V12 c0 4.5 -3.2 7.6 -8 9 c-4.8 -1.4 -8 -4.5 -8 -9 V6 Z", "M8.5 12 L11 14.5 L15.5 9.5"],
  lightbulb: ["M9 17 h6", "M10 20.5 h4", "M8.6 14 a6 6 0 1 1 6.8 0 c-0.6 0.5 -0.9 1.2 -0.9 3 h-5 c0 -1.8 -0.3 -2.5 -0.9 -3 Z"],
};

export const ICON_NAMES = Object.keys(ICONS);

/** The inline SVG for an icon, or an empty box when the name is unknown. */
export function iconSvg(name: string): string {
  const paths = ICONS[name] ?? ["M4 4 H20 V20 H4 Z"];
  const body = paths.map((d) => `<path d="${d}" pathLength="1" style="stroke-dasharray:1;stroke-dashoffset:var(--m-draw,0)"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;overflow:visible">${body}</svg>`;
}
