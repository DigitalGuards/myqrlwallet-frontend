import { useId, type SVGProps } from "react";
import { MARK_BLOCKS } from "@/components/Core/Header/MyQRLWalletLogo/markBlocks";

/** A poured blob of wax: a circle whose edge wobbles, as one closed curve. */
function blob(radius: number): string {
  const count = 72;
  const at = (i: number): [number, number] => {
    const a = ((i % count) / count) * 2 * Math.PI;
    const r =
      radius *
      (1 +
        0.034 * Math.sin(3 * a + 0.7) +
        0.026 * Math.sin(5 * a + 2.2) +
        0.017 * Math.sin(8 * a + 0.4) +
        0.012 * Math.sin(13 * a));
    return [100 + r * Math.cos(a), 100 + r * Math.sin(a)];
  };
  const n = (value: number) => value.toFixed(2);
  let path = `M${at(0).map(n).join(" ")}`;
  for (let i = 0; i < count; i += 1) {
    const [ax, ay] = at(i + count - 1);
    const [bx, by] = at(i);
    const [cx, cy] = at(i + 1);
    const [dx, dy] = at(i + 2);
    path += `C${n(bx + (cx - ax) / 6)} ${n(by + (cy - ay) / 6)} ${n(cx - (dx - bx) / 6)} ${n(cy - (dy - by) / 6)} ${n(cx)} ${n(cy)}`;
  }
  return `${path}Z`;
}

const EDGE = blob(92);
const RIM = blob(89.5);

function Mark({ scale, dx = 0, dy = 0, fill, opacity = 1 }: { scale: number; dx?: number; dy?: number; fill: string; opacity?: number }) {
  return (
    <g transform={`translate(100 100) scale(${String(scale)}) translate(${String(dx - 12)} ${String(dy - 12)})`} fill={fill} fillOpacity={opacity}>
      {MARK_BLOCKS.map(([x, y]) => (
        <rect key={`${String(x)}-${String(y)}`} x={x} y={y} width={4.4} height={4.4} rx={0.7} />
      ))}
    </g>
  );
}

/** The wallet's omega pressed into orange wax. `small` leaves out the inner ring. */
export function WaxSeal({ small = false, ...props }: SVGProps<SVGSVGElement> & { small?: boolean }) {
  const id = useId();
  const url = (name: string) => `url(#${id}${name})`;
  const scale = small ? 3.75 : 2.95;
  return (
    <svg viewBox="0 0 200 200" aria-hidden="true" focusable="false" {...props}>
      <defs>
        <radialGradient id={`${id}wax`} cx=".34" cy=".26" r=".9">
          <stop offset="0" stopColor="#ffb054" />
          <stop offset=".42" stopColor="#f97316" />
          <stop offset="1" stopColor="#bd3b06" />
        </radialGradient>
        <linearGradient id={`${id}dish`} x1=".15" y1=".1" x2=".85" y2=".92">
          <stop offset="0" stopColor="#c4470a" />
          <stop offset=".55" stopColor="#ee6a13" />
          <stop offset="1" stopColor="#ff9d42" />
        </linearGradient>
        <linearGradient id={`${id}rim`} x1=".12" y1=".08" x2=".88" y2=".94">
          <stop offset="0" stopColor="#fff" stopOpacity=".85" />
          <stop offset=".4" stopColor="#fff" stopOpacity="0" />
          <stop offset=".62" stopColor="#5a1500" stopOpacity="0" />
          <stop offset="1" stopColor="#5a1500" stopOpacity=".6" />
        </linearGradient>
        <linearGradient id={`${id}lip`} x1=".12" y1=".08" x2=".88" y2=".94">
          <stop offset="0" stopColor="#6b1a00" stopOpacity=".62" />
          <stop offset=".45" stopColor="#6b1a00" stopOpacity=".08" />
          <stop offset=".6" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#ffe2b8" stopOpacity=".95" />
        </linearGradient>
      </defs>
      <path d={EDGE} fill={url("wax")} />
      <path d={RIM} fill="none" stroke={url("rim")} strokeWidth="4" />
      <circle cx="100" cy="100" r="67" fill={url("dish")} />
      <circle cx="100" cy="100" r="66" fill="none" stroke={url("lip")} strokeWidth="4.5" />
      {!small && (
        <>
          <circle cx="101" cy="101.1" r="57.5" fill="none" stroke="#7a2200" strokeOpacity=".38" strokeWidth="1.6" />
          <circle cx="100" cy="100" r="57.5" fill="none" stroke="#ffd2a0" strokeOpacity=".75" strokeWidth="1.5" />
        </>
      )}
      <Mark scale={scale} dx={0.62} dy={0.8} fill="#7a2200" opacity={0.55} />
      <Mark scale={scale} fill="#fff" />
      <path d="M47 52C56 39 69 31 84 28" fill="none" stroke="#fff" strokeOpacity=".62" strokeWidth="6" strokeLinecap="round" />
    </svg>
  );
}

/** Where the wax will go, on a certificate that has no seal yet. */
export function SealPlace(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 200 200" aria-hidden="true" focusable="false" {...props}>
      <circle cx="100" cy="100" r="84" fill="hsl(210 40% 99% / .82)" stroke="hsl(218 18% 52%)" strokeWidth="2" strokeDasharray="7 7" />
      <Mark scale={2.95} fill="hsl(218 18% 40%)" opacity={0.18} />
    </svg>
  );
}
