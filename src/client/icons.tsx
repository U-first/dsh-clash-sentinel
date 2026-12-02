/**
 * Theme-adaptive inline SVG icons for dsh-clash-sentinel.
 */

import React from "react";

export function ShieldSignalIcon(props: {
  size?: number;
  className?: string;
}): React.ReactElement {
  const size = props.size ?? 16;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className}
      aria-hidden="true"
    >
      <path d="M12 3l7 3v5c0 5-3.2 8.7-7 10-3.8-1.3-7-5-7-10V6l7-3z" />
      <path d="M9 12.2l2 2 4-4.2" />
    </svg>
  );
}
