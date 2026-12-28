import { useId, type SVGProps } from "react";

/** Radius, wave height, waves around, copies. */
const RINGS = [
  [0.9, 0.115, 24, 9],
  [0.68, 0.13, 18, 9],
  [0.45, 0.11, 12, 7],
] as const;

function wave(size: number, [radius, height, waves]: (typeof RINGS)[number]): string {
  const steps = waves * 30;
  let path = "";
  for (let i = 0; i <= steps; i += 1) {
    const a = (i / steps) * 2 * Math.PI;
    const r = size * (radius + height * Math.sin(waves * a) * (0.72 + 0.28 * Math.cos((waves / 3) * a)));
    path += `${i ? "L" : "M"}${(r * Math.cos(a)).toFixed(1)} ${(r * Math.sin(a)).toFixed(1)}`;
  }
  return `${path}Z`;
}

const SIZE = 330;
const PATHS = RINGS.map((ring) => wave(SIZE, ring));

/** Security paper: three rings of thin interlaced waves, as on banknotes. `at` is the centre in a 455 x 600 field. */
export function Guilloche({ at, scale = 1, ...props }: SVGProps<SVGSVGElement> & { at: readonly [number, number]; scale?: number }) {
  const id = useId();
  return (
    <svg viewBox="0 0 455 600" preserveAspectRatio="xMidYMid slice" fill="none" stroke="currentColor" strokeWidth={0.8 / scale} aria-hidden="true" focusable="false" {...props}>
      <defs>
        {PATHS.map((d, i) => (
          <path key={d.length} id={`${id}${String(i)}`} d={d} />
        ))}
      </defs>
      <g transform={`translate(${String(at[0])} ${String(at[1])}) scale(${String(scale)})`}>
        {RINGS.map(([, , waves, copies], ring) =>
          Array.from({ length: copies }, (_, k) => (
            <use key={`${String(waves)}-${String(k)}`} href={`#${id}${String(ring)}`} transform={`rotate(${String((360 / waves / copies) * k)})`} />
          )),
        )}
      </g>
    </svg>
  );
}
