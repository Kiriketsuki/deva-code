import type { SVGProps } from "react";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 112 56" xmlns="http://www.w3.org/2000/svg">
      {/* Geometric DC monogram for Deva Code (keeps T3Wordmark export for call-site stability). */}
      <path
        d="M8 6H30C44.3594 6 54 15.193 54 28C54 40.807 44.3594 50 30 50H8V6ZM20 16.5V39.5H29.5C37.2 39.5 42 35.1 42 28C42 20.9 37.2 16.5 29.5 16.5H20ZM86 6C94.5 6 101.6 9.3 106.4 15.1L97.4 22.3C94.5 18.6 90.6 16.5 86 16.5C77.8 16.5 72.5 21.3 72.5 28C72.5 34.7 77.8 39.5 86 39.5C90.6 39.5 94.5 37.4 97.4 33.7L106.4 40.9C101.6 46.7 94.5 50 86 50C70.8 50 60 40.7 60 28C60 15.3 70.8 6 86 6Z"
        fill="currentColor"
      />
    </svg>
  );
}
