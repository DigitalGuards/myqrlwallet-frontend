import { readFileSync } from "fs";
import { join } from "path";

type Color = [number, number, number];

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const css = read("src/index.css");
const [darkRules, lightRules] = [
  css.slice(css.indexOf("  :root {")),
  css.slice(css.indexOf('  :root[data-theme="light"] {')),
];

/** The first value of a color token in the given rules, as red, green, blue. */
function token(rules: string, name: string): Color {
  const match = new RegExp(`--${name}: ([\\d.]+) ([\\d.]+)% ([\\d.]+)%;`).exec(rules);
  if (!match) throw new Error(`No value for ${name}`);
  const [hue, saturation, lightness] = [match[1], match[2], match[3]].map(Number);
  const l = (lightness ?? 0) / 100;
  const a = ((saturation ?? 0) / 100) * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + (hue ?? 0) / 30) % 12;
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [channel(0), channel(8), channel(4)];
}

const fromHex = (hex: string): Color => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

const over = (top: Color, below: Color, opacity: number): Color => [
  top[0] * opacity + below[0] * (1 - opacity),
  top[1] * opacity + below[1] * (1 - opacity),
  top[2] * opacity + below[2] * (1 - opacity),
];

function luminance(color: Color): number {
  const linear = (value: number) => {
    const share = value / 255;
    return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(color[0]) + 0.7152 * linear(color[1]) + 0.0722 * linear(color[2]);
}

function contrast(one: Color, other: Color): number {
  const [bright, dim] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return ((bright ?? 0) + 0.05) / ((dim ?? 0) + 0.05);
}

const treeOpacity =
  Number(/ opacity-(\d+)"\s+src="\/tree\.svg"/.exec(read("src/components/Core/Layout/Layout.tsx"))?.[1]) / 100;
const treeColors = [...new Set(read("public/tree.svg").match(/#[0-9a-f]{6}/g) ?? [])];

// On an iPhone the tree's lines run right behind the small text of a page that
// has no card, such as Tools and Settings.
describe.each([
  ["dark", darkRules],
  ["light", lightRules],
])("small text in the %s theme", (_theme, rules) => {
  const text = token(rules, "muted-foreground");
  const page = token(rules, "background");

  it("keeps 7 to 1 on the page and on every line of the tree", () => {
    expect(treeColors).toHaveLength(3);
    expect(contrast(text, page)).toBeGreaterThanOrEqual(7);
    for (const color of treeColors) {
      expect(contrast(text, over(fromHex(color), page, treeOpacity))).toBeGreaterThanOrEqual(7);
    }
  });

  it("leaves the tree a hint", () => {
    for (const color of treeColors) {
      expect(contrast(over(fromHex(color), page, treeOpacity), page)).toBeLessThan(1.1);
    }
  });
});
