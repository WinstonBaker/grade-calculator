// Convert sRGB to OKLCH and back so the sampled grade colors follow the
// same perceptual interpolation as the displayed CSS gradient.
function toOklch(hex) {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L, C: Math.hypot(a, bb), h: Math.atan2(bb, a) };
}

function fromOklch({ L, C, h }) {
  const a = C * Math.cos(h), b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return `#${rgb.map((v) => {
    const encoded = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(Math.max(0, Math.min(1, encoded)) * 255).toString(16).padStart(2, "0");
  }).join("")}`;
}

export function gradientColor(stops, position) {
  if (position <= 0) return stops[0];
  if (position >= 1) return stops[stops.length - 1];
  const scaled = position * (stops.length - 1);
  const index = Math.floor(scaled), amount = scaled - index;
  const first = toOklch(stops[index]), second = toOklch(stops[index + 1]);
  if (first.C < 0.0001) first.h = second.h;
  if (second.C < 0.0001) second.h = first.h;
  let difference = second.h - first.h;
  if (difference > Math.PI) difference -= 2 * Math.PI;
  if (difference < -Math.PI) difference += 2 * Math.PI;
  return fromOklch({ L: first.L + (second.L - first.L) * amount, C: first.C + (second.C - first.C) * amount, h: first.h + difference * amount });
}

export function gradientScorePosition(key, count, fallback) {
  const position = /^gradient-pos-(\d+)$/.exec(key || "");
  if (position) return Math.max(0, Math.min(1, Number(position[1]) / 1000));
  const index = /^gradient-(\d+)$/.exec(key || "");
  if (index && count > 1) return Math.max(0, Math.min(1, (Number(index[1]) - 1) / (count - 1)));
  return fallback;
}
