/** Small, dependency-free color helpers for the WCAG contrast check (A11Y-005). */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** A color with transparency: `a` runs from 0 (invisible) to 1 (solid). */
export interface Rgba extends Rgb {
  a: number;
}

// the CSS named colors, as name:hex pairs
const NAMED_TABLE =
  "aliceblue:f0f8ff,antiquewhite:faebd7,aqua:00ffff,aquamarine:7fffd4,azure:f0ffff,beige:f5f5dc," +
  "bisque:ffe4c4,black:000000,blanchedalmond:ffebcd,blue:0000ff,blueviolet:8a2be2,brown:a52a2a," +
  "burlywood:deb887,cadetblue:5f9ea0,chartreuse:7fff00,chocolate:d2691e,coral:ff7f50," +
  "cornflowerblue:6495ed,cornsilk:fff8dc,crimson:dc143c,cyan:00ffff,darkblue:00008b," +
  "darkcyan:008b8b,darkgoldenrod:b8860b,darkgray:a9a9a9,darkgreen:006400,darkgrey:a9a9a9," +
  "darkkhaki:bdb76b,darkmagenta:8b008b,darkolivegreen:556b2f,darkorange:ff8c00," +
  "darkorchid:9932cc,darkred:8b0000,darksalmon:e9967a,darkseagreen:8fbc8f,darkslateblue:483d8b," +
  "darkslategray:2f4f4f,darkslategrey:2f4f4f,darkturquoise:00ced1,darkviolet:9400d3," +
  "deeppink:ff1493,deepskyblue:00bfff,dimgray:696969,dimgrey:696969,dodgerblue:1e90ff," +
  "firebrick:b22222,floralwhite:fffaf0,forestgreen:228b22,fuchsia:ff00ff,gainsboro:dcdcdc," +
  "ghostwhite:f8f8ff,gold:ffd700,goldenrod:daa520,gray:808080,green:008000,greenyellow:adff2f," +
  "grey:808080,honeydew:f0fff0,hotpink:ff69b4,indianred:cd5c5c,indigo:4b0082,ivory:fffff0," +
  "khaki:f0e68c,lavender:e6e6fa,lavenderblush:fff0f5,lawngreen:7cfc00,lemonchiffon:fffacd," +
  "lightblue:add8e6,lightcoral:f08080,lightcyan:e0ffff,lightgoldenrodyellow:fafad2," +
  "lightgray:d3d3d3,lightgreen:90ee90,lightgrey:d3d3d3,lightpink:ffb6c1,lightsalmon:ffa07a," +
  "lightseagreen:20b2aa,lightskyblue:87cefa,lightslategray:778899,lightslategrey:778899," +
  "lightsteelblue:b0c4de,lightyellow:ffffe0,lime:00ff00,limegreen:32cd32,linen:faf0e6," +
  "magenta:ff00ff,maroon:800000,mediumaquamarine:66cdaa,mediumblue:0000cd,mediumorchid:ba55d3," +
  "mediumpurple:9370db,mediumseagreen:3cb371,mediumslateblue:7b68ee,mediumspringgreen:00fa9a," +
  "mediumturquoise:48d1cc,mediumvioletred:c71585,midnightblue:191970,mintcream:f5fffa," +
  "mistyrose:ffe4e1,moccasin:ffe4b5,navajowhite:ffdead,navy:000080,oldlace:fdf5e6,olive:808000," +
  "olivedrab:6b8e23,orange:ffa500,orangered:ff4500,orchid:da70d6,palegoldenrod:eee8aa," +
  "palegreen:98fb98,paleturquoise:afeeee,palevioletred:db7093,papayawhip:ffefd5," +
  "peachpuff:ffdab9,peru:cd853f,pink:ffc0cb,plum:dda0dd,powderblue:b0e0e6,purple:800080," +
  "rebeccapurple:663399,red:ff0000,rosybrown:bc8f8f,royalblue:4169e1,saddlebrown:8b4513," +
  "salmon:fa8072,sandybrown:f4a460,seagreen:2e8b57,seashell:fff5ee,sienna:a0522d,silver:c0c0c0," +
  "skyblue:87ceeb,slateblue:6a5acd,slategray:708090,slategrey:708090,snow:fffafa," +
  "springgreen:00ff7f,steelblue:4682b4,tan:d2b48c,teal:008080,thistle:d8bfd8,tomato:ff6347," +
  "turquoise:40e0d0,violet:ee82ee,wheat:f5deb3,white:ffffff,whitesmoke:f5f5f5,yellow:ffff00," +
  "yellowgreen:9acd32";

const NAMED: ReadonlyMap<string, string> = new Map(
  NAMED_TABLE.split(",").map((pair) => pair.split(":") as [string, string]),
);

const byte = (n: number): number => Math.min(255, Math.max(0, Math.round(n)));

/** `0.5`, `50%` and `1` as a number from 0 to 1, or null when it is not one. */
function alphaOf(token: string): number | null {
  const m = /^(\d*\.?\d+)(%?)$/.exec(token);
  if (!m) return null;
  const n = Number(m[1]) / (m[2] === "%" ? 100 : 1);
  return n >= 0 && n <= 1 ? n : null;
}

function channelOf(token: string): number | null {
  const m = /^(\d*\.?\d+)(%?)$/.exec(token);
  if (!m) return null;
  const n = m[2] === "%" ? (Number(m[1]) / 100) * 255 : Number(m[1]);
  return n >= 0 && n <= 255 ? byte(n) : null;
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    hue < 60
      ? [c, x, 0]
      : hue < 120
        ? [x, c, 0]
        : hue < 180
          ? [0, c, x]
          : hue < 240
            ? [0, x, c]
            : hue < 300
              ? [x, 0, c]
              : [c, 0, x];
  return { r: byte((r + m) * 255), g: byte((g + m) * 255), b: byte((b + m) * 255) };
}

/**
 * Parse a CSS color: hex (3, 4, 6 or 8 digits), rgb()/rgba() and hsl()/hsla() in the comma or the
 * space syntax with an optional alpha, and every named color. Anything else (inherit, currentcolor,
 * var(), tokens, gradients) is null, meaning "unknown", so the contrast check skips it.
 */
export function parseColor(value: string): Rgba | null {
  const v = value
    .trim()
    .toLowerCase()
    .replace(/\s*!important$/, "");
  if (v === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  const named = NAMED.get(v);
  if (named) return parseColor(`#${named}`);

  let m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(v);
  if (m) {
    let h = m[1] as string;
    if (h.length <= 4) h = h.replace(/./g, (c) => c + c);
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }

  m = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(v);
  if (!m) return null;
  const tokens = (m[2] as string)
    .trim()
    .split(/[\s,/]+/)
    .filter(Boolean);
  if (tokens.length !== 3 && tokens.length !== 4) return null;
  const a = tokens.length === 4 ? alphaOf(tokens[3] as string) : 1;
  if (a === null) return null;

  if ((m[1] as string).startsWith("rgb")) {
    const [r, g, b] = [0, 1, 2].map((i) => channelOf(tokens[i] as string));
    if (r === null || g === null || b === null) return null;
    return { r: r as number, g: g as number, b: b as number, a };
  }
  const hue = /^(-?\d*\.?\d+)(?:deg)?$/.exec(tokens[0] as string);
  const sat = /^(\d*\.?\d+)%$/.exec(tokens[1] as string);
  const lig = /^(\d*\.?\d+)%$/.exec(tokens[2] as string);
  if (!hue || !sat || !lig) return null;
  const [s, l] = [Number(sat[1]) / 100, Number(lig[1]) / 100];
  if (s > 1 || l > 1) return null;
  return { ...hslToRgb(Number(hue[1]), s, l), a };
}

/** A translucent color laid over a solid one, as the screen would show it. */
export function blend(top: Rgba, under: Rgb): Rgb {
  const mix = (t: number, u: number): number => byte(t * top.a + u * (1 - top.a));
  return { r: mix(top.r, under.r), g: mix(top.g, under.g), b: mix(top.b, under.b) };
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance({ r, g, b }: Rgb): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio, 1 to 21. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
