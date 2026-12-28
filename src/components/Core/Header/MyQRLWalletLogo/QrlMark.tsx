import type { SVGProps } from "react";
import { MARK_BLOCKS } from "./markBlocks";

export function QrlMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {MARK_BLOCKS.map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width={4.4} height={4.4} rx={0.5} />
      ))}
    </svg>
  );
}

export default QrlMark;
