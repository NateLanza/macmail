/** What a test can see of colors: the pixels of a screenshot, and what they are for an eye. */
import type { Locator, Page } from 'playwright/test';

export type Color = readonly [red: number, green: number, blue: number];

interface Pixels {
  width: number;
  /** Line by line. */
  pixels: Color[];
}

/** The pixels of a screenshot. Any page can decode it. */
export async function pixelsOf(reader: Page, screenshot: Buffer): Promise<Pixels> {
  const { width, content } = (await reader.evaluate(`(async () => {
    const bytes = Uint8Array.from(atob('${screenshot.toString('base64')}'), (one) => one.charCodeAt(0));
    const picture = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const { width, height } = picture;
    const context = new OffscreenCanvas(width, height).getContext('2d');
    context.drawImage(picture, 0, 0);
    let content = '';
    for (const value of context.getImageData(0, 0, width, height).data) {
      content += String.fromCharCode(value);
    }
    return { width, content: btoa(content) };
  })()`)) as { width: number; content: string };
  const data = Buffer.from(content, 'base64');
  const pixels = Array.from({ length: data.length / 4 }, (_, at): Color => {
    const [red = 0, green = 0, blue = 0] = data.subarray(at * 4, at * 4 + 3);
    return [red, green, blue];
  });
  return { width, pixels };
}

/** The color behind a text, which most of its pixels have, and the one that differs most from it. */
export async function inkAndPaper(reader: Page, text: Locator) {
  const { pixels } = await pixelsOf(reader, await text.screenshot());
  const counts = new Map<string, number>();
  for (const pixel of pixels) counts.set(pixel.join(), (counts.get(pixel.join()) ?? 0) + 1);
  const [most = ''] = [...counts].sort(([, a], [, b]) => b - a)[0] ?? [];
  const [red = 0, green = 0, blue = 0] = most.split(',').map(Number);
  const paper: Color = [red, green, blue];
  const ink = pixels.reduce((a, b) => (contrast(b, paper) > contrast(a, paper) ? b : a), paper);
  return { ink, paper };
}

export function colorOf(css: string): Color {
  const [red = 0, green = 0, blue = 0] = /^#(..)(..)(..)$/.exec(css)
    ? [1, 3, 5].map((at) => Number.parseInt(css.slice(at, at + 2), 16))
    : (css.match(/[\d.]+/g) ?? []).map(Number);
  return [red, green, blue];
}

/** The largest difference in one of the three channels. */
export const difference = (one: Color, other: Color) =>
  Math.max(...one.map((value, at) => Math.abs(value - (other[at] ?? 0))));

const linear = (value: number) =>
  value <= 10.31475 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4;

/** As WCAG counts it, from 1 to 21. */
export function contrast(one: Color, other: Color): number {
  const [light = 0, dark = 0] = [one, other]
    .map(([red, green, blue]) => {
      return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
    })
    .sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

/** Lightness from 0 to 1 and hue in degrees, as `oklch()` has them. */
export function look(color: Color): { lightness: number; hue: number } {
  const [red, green, blue] = color.map(linear) as [number, number, number];
  const long = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue);
  const middle = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue);
  const short = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue);
  const a = 1.9779984951 * long - 2.428592205 * middle + 0.4505937099 * short;
  const b = 0.0259040371 * long + 0.7827717662 * middle - 0.808675766 * short;
  return {
    lightness: 0.2104542553 * long + 0.793617785 * middle - 0.0040720468 * short,
    hue: (Math.atan2(b, a) * 180) / Math.PI,
  };
}

/** Around the circle, so at most 180. */
export function hueDifference(one: Color, other: Color): number {
  const apart = Math.abs(look(one).hue - look(other).hue) % 360;
  return Math.min(apart, 360 - apart);
}
