/** How large an SVG drawing is, in pixels: what it says itself, or else the size of the area it draws on. */
const UNITS: Record<string, number> = { "": 1, px: 1, pt: 96 / 72, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };
/** The opening <svg> tag; a ">" inside an attribute does not end it. */
const TAG = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/i;

export function svgSize(text: string): { width: number; height: number } | null {
  const tag = TAG.exec(text)?.[0];
  if (!tag) return null;
  const attr = (name: string): string => new RegExp(`\\s${name}\\s*=\\s*["']\\s*([^"']+?)\\s*["']`, "i").exec(tag)?.[1] ?? "";
  const px = (value: string): number => {
    const m = /^([\d.]+)([a-z]*)$/i.exec(value);
    return m ? Number(m[1]) * (UNITS[m[2].toLowerCase()] ?? NaN) : NaN;
  };
  const [width, height] = [px(attr("width")), px(attr("height"))];
  const [, , boxW, boxH] = attr("viewBox").split(/[\s,]+/).map(Number);
  const size = width > 0 && height > 0 ? { width, height } : boxW > 0 && boxH > 0 ? (width > 0 ? { width, height: (width * boxH) / boxW } : height > 0 ? { width: (height * boxW) / boxH, height } : { width: boxW, height: boxH }) : null;
  return size && { width: Math.max(1, Math.round(size.width)), height: Math.max(1, Math.round(size.height)) };
}

/**
 * The same drawing with its size written in it. Without one, a browser shows an
 * SVG at whatever size the page happens to leave for it.
 */
export function sizedSvg(file: Buffer): Buffer {
  // latin1 keeps every byte as it is, whatever the file's encoding.
  const text = file.toString("latin1");
  const size = svgSize(text);
  if (!size) return file;
  return Buffer.from(
    text.replace(TAG, (tag) => tag.replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*')/gi, "").replace(/^<svg/i, (open) => `${open} width="${size.width}" height="${size.height}"`)),
    "latin1"
  );
}
