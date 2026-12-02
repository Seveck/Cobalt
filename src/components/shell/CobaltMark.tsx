import cobaltLogo from "@/assets/cobalt-logo.png";

interface CobaltMarkProps {
  size?: number;
  className?: string;
}

/** The Cobalt logo (the faceted "C"), drawn inside a `size` × `size` box. */
export function CobaltMark({ size = 20, className = "" }: CobaltMarkProps) {
  return (
    <img
      src={cobaltLogo}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={`select-none object-contain ${className}`}
    />
  );
}
