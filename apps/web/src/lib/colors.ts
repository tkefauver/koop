// Note colours (light / dark) and original background patterns.
export interface NoteColor {
  id: string;
  name: string;
  light: string;
  dark: string;
}

export const COLORS: NoteColor[] = [
  { id: 'default', name: 'Default', light: 'transparent', dark: 'transparent' },
  { id: 'coral', name: 'Coral', light: '#faafa8', dark: '#77172e' },
  { id: 'peach', name: 'Peach', light: '#f39f76', dark: '#692b17' },
  { id: 'sand', name: 'Sand', light: '#fff8b8', dark: '#7c4a03' },
  { id: 'mint', name: 'Mint', light: '#e2f6d3', dark: '#264d3b' },
  { id: 'sage', name: 'Sage', light: '#b4ddd3', dark: '#0c625d' },
  { id: 'fog', name: 'Fog', light: '#d4e4ed', dark: '#256377' },
  { id: 'storm', name: 'Storm', light: '#aeccdc', dark: '#284255' },
  { id: 'dusk', name: 'Dusk', light: '#d3bfdb', dark: '#472e5b' },
  { id: 'blossom', name: 'Blossom', light: '#f6e2dd', dark: '#6c394f' },
  { id: 'clay', name: 'Clay', light: '#e9e3d4', dark: '#4b443a' },
  { id: 'chalk', name: 'Chalk', light: '#efeff1', dark: '#232427' },
];

const svg = (body: string, w = 120, h = 120) =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}' viewBox='0 0 ${w} ${h}'><g fill='none' stroke='%23000' stroke-opacity='.13' stroke-width='2' stroke-linecap='round'>${body}</g></svg>`).replace(/%2523/g, '%23')}")`;

export interface Background {
  id: string;
  name: string;
  css: string; // background-image
  size?: string;
  position?: string;
  repeat?: string;
}

export const BACKGROUNDS: Background[] = [
  { id: 'none', name: 'No background', css: 'none' },
  { id: 'dots', name: 'Dots', css: svg(`<circle cx='15' cy='15' r='3' fill='%23000' fill-opacity='.12' stroke='none'/><circle cx='75' cy='75' r='3' fill='%23000' fill-opacity='.12' stroke='none'/>`), size: '60px' },
  { id: 'grid', name: 'Grid paper', css: svg(`<path d='M0 30H120M0 60H120M0 90H120M30 0V120M60 0V120M90 0V120' stroke-width='1'/>`), size: '80px' },
  { id: 'lines', name: 'Ruled', css: svg(`<path d='M0 29H120M0 59H120M0 89H120M0 119H120' stroke-width='1.2'/>`), size: '120px 48px' },
  { id: 'waves', name: 'Waves', css: svg(`<path d='M0 30q15-12 30 0t30 0 30 0 30 0M0 90q15-12 30 0t30 0 30 0 30 0'/>`), size: '100px' },
  { id: 'peaks', name: 'Peaks', css: svg(`<path d='M0 120l35-50 20 25 25-45 40 70' stroke-width='2.5'/><circle cx='95' cy='25' r='9'/>`, 120, 120), size: '200px', position: 'right bottom', repeat: 'no-repeat' },
  { id: 'confetti', name: 'Confetti', css: svg(`<path d='M10 20l8 4M60 12l-3 8M100 30l6-6M30 70l7 3M80 60l-4 7M15 105l6-5M65 100l8 2M105 90l-2 8'/>`), size: '110px' },
  { id: 'leaves', name: 'Leaves', css: svg(`<path d='M20 60c10-25 35-30 45-25-5 15-25 35-45 25zM20 60l30-18M80 110c5-18 25-22 32-18-4 11-18 24-32 18zM80 110l22-13'/>`), size: '140px' },
  { id: 'stars', name: 'Stars', css: svg(`<path d='M25 15l3 8 8 1-6 5 2 8-7-4-7 4 2-8-6-5 8-1zM85 70l2 6 6 .5-4.5 4 1.5 6-5-3-5 3 1.5-6-4.5-4 6-.5z'/><circle cx='95' cy='20' r='1.5'/><circle cx='30' cy='95' r='1.5'/>`), size: '120px' },
  { id: 'bubbles', name: 'Bubbles', css: svg(`<circle cx='30' cy='35' r='14'/><circle cx='85' cy='80' r='22'/><circle cx='90' cy='20' r='6'/><circle cx='25' cy='100' r='8'/>`), size: '150px' },
];

export const colorById = (id: string) => COLORS.find((c) => c.id === id) ?? COLORS[0];
export const bgById = (id: string) => BACKGROUNDS.find((b) => b.id === id) ?? BACKGROUNDS[0];

export function noteStyle(color: string, bg: string, dark: boolean): React.CSSProperties {
  const c = colorById(color);
  const b = bgById(bg);
  const style: React.CSSProperties & Record<`--${string}`, string> = {};
  if (c.id !== 'default') {
    style.backgroundColor = dark ? c.dark : c.light;
    style['--note-bg'] = style.backgroundColor;
    style.borderColor = 'transparent';
  }
  if (b.id !== 'none') {
    style.backgroundImage = dark ? b.css.replace(/%23000/g, '%23fff') : b.css;
    style.backgroundSize = b.size;
    style.backgroundPosition = b.position ?? 'left top';
    style.backgroundRepeat = b.repeat ?? 'repeat';
    // Tiling patterns also go on a phone's sticky back/pin bar, so it matches the note.
    if (style.backgroundRepeat !== 'no-repeat') {
      style['--note-pattern'] = style.backgroundImage as string;
      style['--note-pattern-size'] = b.size ?? 'auto';
    }
  }
  return style;
}
