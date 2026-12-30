import type { CSSProperties } from "react";
export function PlanMark({ index: k }: { index: number }) {
  const key = "bz" + k,
    number = k + 1,
    w = 31,
    gap = 4,
    height = [42, 62, 82],
    cx = 72;
  const offset = cx - (3 * w + 2 * gap) / 2;
  const ref = (n: string) => "url(#" + key + n + ")";
  const panes = Array.from({ length: 3 }, (_, j) => {
    const shift = offset + j * (w + gap),
      rise = height[j],
      lift = [0, 4, 14][j],
      top = 91 - rise,
      b = 90 - lift;
    const bottom = [4, 9, 17][j];
    const d = `M0 ${top + 5}Q0 ${top} 5 ${top}H26Q31 ${top} 31 ${top + 5}V${b - bottom - 4}Q31 ${b - bottom} 28 ${b - bottom + 1.5}Q14 ${b - bottom * 0.24} 5 ${b}Q0 ${b + 1} 0 ${b - 4}Z`;
    if (j >= number)
      return (
        <path
          key={j}
          transform={`translate(${shift} 0)`}
          d={d}
          fill="currentColor"
          fillOpacity=".085"
          stroke="currentColor"
          strokeOpacity=".19"
          strokeWidth="1.2"
        />
      );
    return (
      <g key={j} transform={`translate(${shift} 0)`}>
        <g className="pane" style={{ "--delay": j * 45 + "ms" } as CSSProperties}>
          <defs>
            <clipPath id={`${key}cut${j}`}>
              <path d={d} />
            </clipPath>
          </defs>
          <path d={d} transform="translate(2 1.3)" fill="#0634b5" />
          <path d={d} fill={`${ref("rim")}`} />
          <g clipPath={`url(#${key}cut${j})`}>
            <path d={d} fill={`${ref("front")}`} opacity={`${[0.94, 0.83, 0.7][j]}`} />
            <path
              d={`M-8 ${b - 18} Q13 ${b - 21 - bottom} 35 ${top + 6}V102H-8Z`}
              fill={`${ref("face")}`}
              opacity=".85"
            />
            <path
              d={`M-1 ${top + 3}Q12 ${top + 12} 32 ${top + 5}L32 ${top - 1}H-1Z`}
              fill="white"
              opacity=".23"
            />
            <path
              d={`M2 ${top + 5}V${b - 5}M29 ${top + 6}V${b - bottom - 6}`}
              stroke="#ebfbff"
              opacity=".5"
              strokeWidth="1.1"
            />
            <path
              d={`M-1 ${b - 6}Q17 ${b - 8 - bottom * 0.4} 34 ${b - bottom - 12}L34 96H-1Z`}
              fill="#0025a8"
              opacity=".28"
            />
            <path d={d} fill="none" stroke="white" strokeWidth="1.75" opacity=".68" />
          </g>
        </g>
      </g>
    );
  });
  return (
    <svg className="crest" aria-hidden="true" viewBox="0 0 144 108">
      <defs>
        <linearGradient id={key + "rim"} x2="0" y2="1">
          <stop stopColor="#94edff" />
          <stop offset=".34" stopColor="#1685ff" />
          <stop offset="1" stopColor="#002ab9" />
        </linearGradient>
        <linearGradient id={key + "front"} x1=".04" y1=".12" x2=".94" y2=".9">
          <stop stopColor="#1c65ff" />
          <stop offset=".42" stopColor="#008fff" />
          <stop offset=".83" stopColor="#192bd8" />
          <stop offset="1" stopColor="#081da5" />
        </linearGradient>
        <linearGradient id={key + "face"} x1=".1" y1="1" x2=".55" y2="0">
          <stop stopColor="#00179b" />
          <stop offset=".47" stopColor="#003cdf" />
          <stop offset="1" stopColor="#30ccff" stopOpacity=".38" />
        </linearGradient>
        <radialGradient id={`${key}shadow`}>
          <stop stopColor="#0963f3" stopOpacity=".28" />
          <stop offset="1" stopColor="#2b8cff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse
        cx={`${72 - (3 - number) * 17}`}
        cy="97"
        rx={`${15 + number * 17}`}
        ry="6"
        fill={`${ref("shadow")}`}
      />
      {panes}
    </svg>
  );
}
