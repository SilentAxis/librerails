// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/** A QR code for a link, drawn as crisp SVG at any size. */

import { useMemo } from 'react';
import { qrPath } from './qrPath';

export function Qr({ text, label, className }: { text: string; label: string; className?: string }) {
  const { size, d } = useMemo(() => qrPath(text), [text]);
  const quiet = 4; // the blank border scanners need
  const full = size + quiet * 2;
  return (
    <svg
      className={className ? `qr ${className}` : 'qr'}
      viewBox={`${-quiet} ${-quiet} ${full} ${full}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect x={-quiet} y={-quiet} width={full} height={full} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}
