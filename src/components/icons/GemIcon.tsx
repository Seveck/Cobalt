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
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      {...rest}
    >
      <polygon points="6.5,4 17.5,4 21.5,9.5 12,20 2.5,9.5" vectorEffect={vectorEffect} />
      <line x1="2.5" y1="9.5" x2="21.5" y2="9.5" vectorEffect={vectorEffect} />
      <polyline points="8,9.5 12,20 16,9.5" vectorEffect={vectorEffect} />
      <polyline points="10,4 8,9.5" vectorEffect={vectorEffect} />
      <polyline points="14,4 16,9.5" vectorEffect={vectorEffect} />
      {children}
    </svg>
  );
});

GemIcon.displayName = "GemIcon";
