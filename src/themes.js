export const THEMES = [
  { id: 'original', name: 'Original', light: ['#ffffff', '#111111'], dark: ['#000000', '#e6e6e6'], font: 'original' },
  { id: 'quiet', name: 'Quiet', light: ['#4b4b4f', '#d9d9db'], dark: ['#1c1c1e', '#a3a3a8'], font: 'original' },
  { id: 'paper', name: 'Paper', light: ['#efece5', '#1d1c1a'], dark: ['#2b2a27', '#e2ded4'], font: 'charter', paper: true },
  { id: 'bold', name: 'Bold', light: ['#ffffff', '#000000'], dark: ['#000000', '#ffffff'], font: 'sf', bold: true },
  { id: 'calm', name: 'Calm', light: ['#efe1c4', '#3b2f20'], dark: ['#2f2920', '#dccdaa'], font: 'newyork' },
  { id: 'focus', name: 'Focus', light: ['#fffcf0', '#1e1e1e'], dark: ['#1a1916', '#eae5d5'], font: 'charter', weight: 500 },
]
export const FONTS = [
  { id: 'original', name: 'Original' },
  { id: 'athelas', name: 'Athelas', css: "'Athelas','Libre Baskerville',serif", g: 'Libre+Baskerville:ital,wght@0,400;0,700;1,400' },
  { id: 'charter', name: 'Charter', css: "'Charter','Bitstream Charter','Literata',serif", g: 'Literata:ital,opsz,wght@0,7..72,400..800;1,7..72,400' },
  { id: 'georgia', name: 'Georgia', css: "Georgia,'Gelasio',serif", g: 'Gelasio:ital,wght@0,400..700;1,400' },
  { id: 'iowan', name: 'Iowan', css: "'Iowan Old Style','Sorts Mill Goudy',serif", g: 'Sorts+Mill+Goudy:ital@0;1' },
  { id: 'newyork', name: 'New York', css: "'New York',ui-serif,'Source Serif 4',serif", g: 'Source+Serif+4:ital,opsz,wght@0,8..60,400..800;1,8..60,400' },
  { id: 'palatino', name: 'Palatino', css: "'Palatino','Palatino Linotype','EB Garamond',serif", g: 'EB+Garamond:ital,wght@0,400..800;1,400' },
  { id: 'sf', name: 'San Francisco', css: "-apple-system,system-ui,'Inter',sans-serif", g: 'Inter:wght@400..800' },
  { id: 'seravek', name: 'Seravek', css: "'Seravek','Nunito Sans',sans-serif", g: 'Nunito+Sans:wght@400..800' },
  { id: 'times', name: 'Times New Roman', css: "'Times New Roman','Tinos',serif", g: 'Tinos:ital,wght@0,400;0,700;1,400' },
  { id: 'atkinson', name: 'Atkinson Hyperlegible', css: "'Atkinson Hyperlegible',sans-serif", g: 'Atkinson+Hyperlegible:ital,wght@0,400;0,700;1,400' },
]
export const HL_COLORS = {
  yellow: '#ffd60a', green: '#5fd068', blue: '#64b5f6', pink: '#ff7eb6', purple: '#b39ddb',
}
export const DEFAULT_SETTINGS = {
  theme: 'original', appearance: 'auto', fontSize: 100, font: null, bold: false,
  lineHeight: 1.5, letterSpacing: 0, wordSpacing: 0, margins: 'normal', justify: true,
  columns: 'auto', flow: 'paginated', animated: true, brightness: 1, hlColor: 'yellow', pdfZoom: 'fit-page',
  voice: 'af_heart', rate: 1, engine: 'auto', keepAwake: true, followAlong: true,
}
export const isDark = appearance =>
  appearance === 'dark' || (appearance === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches)

export const themeColors = s => {
  const t = THEMES.find(t => t.id === s.theme) ?? THEMES[0]
  const [bg, fg] = isDark(s.appearance) ? t.dark : t.light
  return { bg, fg, t, dark: isDark(s.appearance) || t.id === 'quiet' }
}

export const readerCSS = s => {
  const { bg, fg, t, dark } = themeColors(s)
  const fontId = s.font ?? t.font
  const font = FONTS.find(f => f.id === fontId)
  const bold = s.bold || t.bold
  const imp = font?.g ? `@import url('https://fonts.googleapis.com/css2?family=${font.g}&display=swap');\n` : ''
  const hl = Object.entries(HL_COLORS).map(([k, c]) =>
    `::highlight(f-hl-${k}){background-color:${c}${dark ? '66' : '73'}}`).join('\n')
  return `${imp}@namespace epub "http://www.idpf.org/2007/ops";
html{color-scheme:${dark ? 'dark' : 'light'};background:${bg}!important;color:${fg}!important;font-size:${s.fontSize}%!important;-webkit-text-size-adjust:none}
body{background:transparent!important;color:${fg}!important;${t.weight ? `font-weight:${t.weight};` : ''}${bold ? 'font-weight:650;' : ''}}
body *:not(img):not(svg):not(svg *){color:inherit!important;background-color:transparent!important;border-color:${fg}33!important}
a,a *{color:${dark ? '#6cb4ff' : '#0a66d8'}!important}
${font?.css ? `body,body *:not(pre):not(code):not(kbd):not(samp){font-family:${font.css}!important}` : ''}
${bold ? 'b,strong,h1,h2,h3,h4,h5,h6{font-weight:800!important}' : ''}
p,li,blockquote,dd,div{line-height:${s.lineHeight}!important;letter-spacing:${s.letterSpacing}em!important;word-spacing:${s.wordSpacing}em!important}
p,li,blockquote,dd{text-align:${s.justify ? 'justify' : 'start'};-webkit-hyphens:auto;hyphens:auto;widows:2;orphans:2}
[align=center]{text-align:center}[align=right]{text-align:right}
pre{white-space:pre-wrap!important}
img,svg{max-width:100%}
${dark ? 'img{filter:brightness(.9)}' : ''}
aside[epub|type~="footnote"],aside[epub|type~="endnote"],aside[epub|type~="note"],aside[epub|type~="rearnote"]{display:none}
::selection{background:${dark ? '#ffd60a55' : '#ffd60a80'}}
::highlight(f-tts){background-color:${dark ? '#ffd60a40' : '#ffe86a'};color:inherit}
::highlight(f-search){background-color:#ff9f0a88}
::highlight(f-ul){text-decoration:underline 2px #ff3b30;text-underline-offset:3px}
${hl}`
}
export const marginGap = m => ({ narrow: '4%', normal: '7%', wide: '12%' }[m] ?? '7%')
