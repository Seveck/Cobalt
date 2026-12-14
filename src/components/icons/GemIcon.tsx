import { forwardRef } from "react";
import type { LucideIcon, LucideProps } from "lucide-react";

/**
 * Custom faceted-gem icon matching the Cobalt logo.
 * Drop-in compatible with Lucide icons (`LucideIcon` / `LucideProps`).
 */
export const GemIcon: LucideIcon = forwardRef<SVGSVGElement, LucideProps>(function GemIcon(
  {
    color = "currentColor",
    size = 24,
    width,
    height,
    strokeWidth = 2,
    absoluteStrokeWidth = false,
    nonScalingStroke = false,
    className,
    children,
    ...rest
  },
  ref,
) {
  const resolvedStrokeWidth = absoluteStrokeWidth
    ? (Number(strokeWidth) * 24) / Number(size)
    : strokeWidth;
  const vectorEffect = nonScalingStroke ? "non-scaling-stroke" : undefined;

  return (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      width={width ?? size}
      height={height ?? size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={resolvedStrokeWidth}
      strokeLinecap="square"
      strokeLinejoin="miter"
      strokeMiterlimit={10}
      className={className}
      {...rest}
    >
      <polygon points="2,9 8,9 12,21" fill="currentColor" fillOpacity={0.35} stroke="none" />
      <polygon points="7,3 17,3 22,9 12,21 2,9" vectorEffect={vectorEffect} />
      <line x1="2" y1="9" x2="22" y2="9" vectorEffect={vectorEffect} />
      <polyline points="8,9 12,21 16,9" vectorEffect={vectorEffect} />
      <polyline points="7,3 8,9" vectorEffect={vectorEffect} />
      <polyline points="17,3 16,9" vectorEffect={vectorEffect} />
      {children}
    </svg>
  );
});

GemIcon.displayName = "GemIcon";
