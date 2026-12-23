const palette = [
  ['#cfc0ff', '#8564f8', '#5131c8'],
  ['#96d5ff', '#499bfa', '#1762cf'],
  ['#ffdd9b', '#ff9a48', '#ed602f'],
  ['#97efcf', '#39c69b', '#008e74'],
]
export function Art({ i }: { i: number }) {
  const [light, base, dark] = palette[i]
  return (
    <svg className="art" viewBox="0 0 125 105" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={'front' + i} x2=".55" y2="1">
          <stop stopColor={light} />
          <stop offset="1" stopColor={base} />
        </linearGradient>
        <linearGradient id={'edge' + i} x2=".4" y2="1">
          <stop stopColor={base} />
          <stop offset="1" stopColor={dark} />
        </linearGradient>
      </defs>
      <g stroke={base} strokeWidth="1.5" opacity=".48">
        <path d="M14 40h8m-4-4v8m88-24h10m-5-5v10M100 86h7m-3.5-3.5v7" />
        <circle cx="28" cy="82" r="2" />
        <circle cx="90" cy="9" r="1.5" />
      </g>
      <ellipse cx="67" cy="91" rx="34" ry="4" fill={dark} opacity=".11" />
      <g transform="rotate(-10 65 55)">
        {i === 0 ? (
          <>
            <path fill="url(#edge0)" d="M26 32q0-6 6-6h19l7 8h38q5 0 5 5v39q0 5-6 5H31q-5 0-5-7Z" />
            <rect
              x="36"
              y="31"
              width="55"
              height="45"
              rx="4"
              transform="rotate(9 64 54)"
              fill="#e5dcff"
            />
            <rect x="36" y="28" width="56" height="47" rx="4" fill="white" />
            <path d="M45 37h29m-29 6h39" stroke="#c6b8ff" strokeWidth="3" strokeLinecap="round" />
            <path
              fill="url(#front0)"
              stroke="#ffffff88"
              d="M28 51q0-4 5-4h70q5 0 4 5l-6 27q-1 5-6 5H35q-5 0-5-5Z"
            />
            <path stroke="#fff" strokeWidth="3" strokeLinecap="round" d="M79 57h16" />
          </>
        ) : i === 1 ? (
          <>
            <rect x="30" y="38" width="71" height="47" rx="6" fill="url(#edge1)" />
            <rect x="30" y="39" width="69" height="43" rx="6" fill="url(#front1)" />
            <path fill="white" d="M58 55q0-2 2-1l15 8q2 1 0 2l-15 8q-2 1-2-1Z" />
            <rect x="29" y="37" width="72" height="11" rx="2" fill="#2664d2" />
            <path d="M42 37l8 11m9-11 8 11m9-11 8 11" stroke="white" strokeWidth="8" />
            <g transform="rotate(-14 30 37)">
              <rect x="29" y="24" width="72" height="12" rx="3" fill="url(#edge1)" />
              <path d="M49 24l-8 12m25-12-8 12m25-12-8 12" stroke="#fff" strokeWidth="8" />
            </g>
          </>
        ) : i === 2 ? (
          <>
            <path stroke={dark} strokeWidth="6" strokeLinecap="round" d="M43 77l-5 7m48-7 5 7" />
            <path stroke={base} strokeWidth="10" strokeLinecap="round" d="M33 31l11-9m39 0 11 9" />
            <circle cx="66" cy="55" r="33" fill="url(#edge2)" />
            <circle cx="63" cy="54" r="33" fill="url(#front2)" />
            <circle cx="63" cy="54" r="26" fill="#fffaf1" />
            <path stroke={dark} strokeLinecap="round" strokeWidth="4" d="M63 37v17l12 8" />
            <circle cx="63" cy="54" r="3" fill={base} />
          </>
        ) : (
          <>
            <path d="M29 38h72v41q0 6-6 6H35q-6 0-6-6Z" fill="url(#edge3)" />
            <rect x="29" y="37" width="68" height="45" rx="5" fill="url(#front3)" />
            <rect x="25" y="26" width="79" height="17" rx="5" fill="url(#edge3)" />
            <rect x="25" y="26" width="75" height="14" rx="4" fill="url(#front3)" />
            <path stroke="#fff" strokeWidth="5" strokeLinecap="round" d="M54 53h18" />
            <circle cx="91" cy="72" r="16" fill="#fff" />
            <path
              d="M83 72l6 6 10-12"
              stroke={dark}
              strokeWidth="4"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          </>
        )}
      </g>
    </svg>
  )
}
const tones = [
  ['#789aaf', '#f6ce95', '#39525b', '#1b3037'],
  ['#304264', '#bdbde0', '#465080', '#1d2344'],
  ['#f08e66', '#ffdca7', '#b95845', '#5b3544'],
  ['#184f80', '#7ed0e8', '#24649a', '#153056'],
  ['#877e95', '#ffd5e1', '#aa6382', '#55394c'],
  ['#55868b', '#bedfc9', '#37706e', '#143739'],
  ['#716497', '#df9484', '#854069', '#3a1a33'],
  ['#273963', '#6191ce', '#162e63', '#0d1d3e'],
]
export function Poster({ n }: { n: number }) {
  const [sky, horizon, hill, ink] = tones[n % 8]
  return (
    <svg className="poster" viewBox="0 0 40 50" aria-hidden="true">
      <defs>
        <linearGradient id={'sky' + n} x2="0" y2="1">
          <stop stopColor={sky} />
          <stop offset=".65" stopColor={horizon} />
        </linearGradient>
      </defs>
      <rect width="40" height="50" fill={'url(#sky' + n + ')'} />
      <circle
        cx={n % 2 ? 11 : 26}
        cy={n % 3 ? 14 : 20}
        r={n % 3 === 1 ? 8 : 5}
        fill="#fff6cf"
        opacity=".9"
      />
      <path
        d={n % 2 ? 'M0 33L14 23L18 26 33 11 40 20V50H0Z' : 'M0 10 L20 28 26 24 40 32V50H0Z'}
        fill={hill}
      />
      {n % 3 === 2 ? (
        <path d="M0 25h5v8h5v-6h2v-5h3v9h7v6h4V27h5v-9h4v6h5v26H0" fill={ink} />
      ) : (
        <path d="M0 29Q19 46 40 25V50H0Z" fill={ink} />
      )}
      <path d="M12 50Q30 43 18 35Q37 44 21 50Z" fill={horizon} opacity=".7" />
      <g fill={ink}>
        <circle cx="19" cy="29" r="1.6" />
        <path d="M18 31l-2 8h6l-2-8Z" />
      </g>
      <path d="M9 9l2 1 2-2m2 5 2 1 2-2" stroke="white" strokeWidth=".6" fill="none" />
    </svg>
  )
}
