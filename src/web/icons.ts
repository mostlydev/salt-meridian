/** One set of symbols for the map and the action bar, drawn on a 16 by 16 grid as thin lines. */
const LINES = {
  move: 'M8 1.5v13M1.5 8h13M6 3.5l2-2l2 2M6 12.5l2 2l2-2M3.5 6l-2 2l2 2M12.5 6l2 2l-2 2',
  attack: 'M8 1.5v4M8 10.5v4M1.5 8h4M10.5 8h4M8 3.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9',
  wreck: 'M2.5 13.5h11M4 13.5V7l3 2V4l2.5 3L12 5v8.5',
  surge: 'M1.5 5c2-2 4-2 6.5 0s4.500 2 6.500 0M1.500 10.500c2-2 4-2 6.500 0s4.500 2 6.500 0',
  merge: 'M2 4l5 4l-5 4M14 4l-5 4l5 4',
  land: 'M8 2v8M4.5 6.800L8 10.300l3.500-3.500M3 13.500h10',
  transfer: 'M2 13.500h3M11 13.500h3M3.500 10.500C4.500 4 11.500 4 12.500 10.500M10 8.500l2.500 2.200l1.800-2.800',
  mark: 'M6 2h4M6.800 2v4.200L3 13a1 1 0 0 0 .9 1.200h8.200A1 1 0 0 0 13 13L9.200 6.200V2M4.800 10h6.400',
  block: 'M2.500 5h11v6h-11zM6 5v3M10 5v3M8 8v3M2.500 8h11',
  use: 'M8 2l1.600 4.400L14 8l-4.400 1.600L8 14l-1.600-4.400L2 8l4.400-1.600z',
  lift: 'M8 13V5M4.500 8.200L8 4.700l3.500 3.500M3 2.500h10',
  drop: 'M8 3v8M4.500 7.800L8 11.300l3.500-3.500M3 13.500h10',
  stance: 'M8 2v12M5 5l3-3l3 3M5 11l3 3l3-3',
  scout: 'M1.500 8C4.500 3.500 11.500 3.500 14.500 8C11.500 12.500 4.500 12.500 1.500 8M8 6a2 2 0 1 0 0 4a2 2 0 1 0 0-4',
  target: 'M2 5V2h3M11 2h3v3M14 11v3h-3M5 14H2v-3M8 6v4M6 8h4',
  guard: 'M8 1.800l5 2v4c0 3.200-2 5.200-5 6.400c-3-1.200-5-3.200-5-6.400v-4z',
  done: 'M3 8.500l3.500 3.500L13 4.500',
} as const;

export type Icon = keyof typeof LINES;

export function icon(name: Icon): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('line-icon');
  const path = document.createElementNS(svg.namespaceURI, 'path') as SVGPathElement;
  path.setAttribute('d', LINES[name]);
  svg.append(path);
  return svg;
}
