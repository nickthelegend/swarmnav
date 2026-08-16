/**
 * The icon set.
 *
 * Authored rather than borrowed, so the whole set shares one geometry: a 24-unit box,
 * 1.5 stroke, round caps and joins, no fills. Mixing libraries — or standing a unicode
 * glyph in for a drawn mark — shows up immediately at small sizes as inconsistent
 * weight, and this interface puts icons directly beside 11px labels.
 */
export type IconName =
  | "mark"
  | "check"
  | "checkCircle"
  | "alert"
  | "xCircle"
  | "info"
  | "copy"
  | "external"
  | "play"
  | "bolt"
  | "shield"
  | "pulse"
  | "clock"
  | "close"
  | "wallet"
  | "layers"
  | "gavel"
  | "inbox"
  | "arrowUp"
  | "arrowDown"
  | "spinner";

const PATHS: Record<IconName, React.ReactNode> = {
  // Three bonded nodes converging on one — the swarm resolving to a single price.
  mark: (
    <>
      <path d="M12 3 5 7v10l7 4 7-4V7l-7-4Z" />
      <path d="M12 8.5 8.5 10.5v4L12 16.5l3.5-2v-4L12 8.5Z" />
    </>
  ),
  check: <path d="m4.5 12.5 5 5 10-11" />,
  checkCircle: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12.5 2.5 2.5L16 9.5" />
    </>
  ),
  alert: (
    <>
      <path d="M10.3 3.9 2.4 17.6A2 2 0 0 0 4.1 20.6h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9v4.5" />
      <path d="M12 17.2h.01" />
    </>
  ),
  xCircle: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m9 9 6 6M15 9l-6 6" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5" />
      <path d="M12 7.8h.01" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2.5" />
      <path d="M5.5 15H5a1.8 1.8 0 0 1-1.8-1.8V5.5A1.8 1.8 0 0 1 5 3.7h7.7A1.8 1.8 0 0 1 14.5 5.5V6" />
    </>
  ),
  external: (
    <>
      <path d="M14 4h6v6" />
      <path d="m10.5 13.5 9-9" />
      <path d="M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5" />
    </>
  ),
  play: <path d="M7 4.8v14.4l12-7.2L7 4.8Z" />,
  bolt: <path d="M13.5 2.5 4.8 13.2h6.1l-.9 8.3 8.7-10.7h-6.1l.9-8.3Z" />,
  shield: (
    <>
      <path d="M12 3 4.5 6v6c0 4.4 3.1 7.9 7.5 9 4.4-1.1 7.5-4.6 7.5-9V6L12 3Z" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
  pulse: <path d="M2.5 12h4l2.5-6.5L13 18.5l2.5-6.5h6" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5.4l3.4 2" />
    </>
  ),
  close: <path d="m5.5 5.5 13 13M18.5 5.5l-13 13" />,
  wallet: (
    <>
      <path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h11a2 2 0 0 1 2 2v1" />
      <rect x="3.5" y="7.5" width="17" height="11.5" rx="2.2" />
      <path d="M16.5 13.2h.01" />
    </>
  ),
  layers: (
    <>
      <path d="m12 3 8.5 4.5L12 12 3.5 7.5 12 3Z" />
      <path d="m3.5 12.5 8.5 4.5 8.5-4.5" />
    </>
  ),
  gavel: (
    <>
      <path d="m13.5 3.5 7 7-2.5 2.5-7-7 2.5-2.5Z" />
      <path d="m9.5 7.5 7 7" />
      <path d="M11 13 4.5 19.5" />
      <path d="M3 21h7" />
    </>
  ),
  inbox: (
    <>
      <path d="M3.5 12.5h4l1.5 3h6l1.5-3h4" />
      <path d="M5.4 5.6 3.5 12.5v5a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-5l-1.9-6.9a2 2 0 0 0-1.9-1.4H7.3a2 2 0 0 0-1.9 1.4Z" />
    </>
  ),
  arrowUp: <path d="M12 19V5m0 0-6 6m6-6 6 6" />,
  arrowDown: <path d="M12 5v14m0 0 6-6m-6 6-6-6" />,
  spinner: <path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5" />,
};

export function Icon({
  name,
  size = 16,
  className,
  strokeWidth = 1.5,
}: {
  name: IconName;
  size?: number;
  className?: string;
  strokeWidth?: number;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
