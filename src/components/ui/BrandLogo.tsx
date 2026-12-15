import { useId } from "react";

interface BrandLogoProps {
  size?: number;
  className?: string;
}

export function BrandLogo({ size = 36, className = "" }: BrandLogoProps) {
  const uid = useId();
  const gradId = `dvc-teal-bg-${uid}`;
  const maskId = `dvc-mic-cutout-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id={gradId} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#06B6D4" />
          <stop offset="52%" stopColor="#00AEB7" />
          <stop offset="100%" stopColor="#0891B2" />
        </linearGradient>
        <mask id={maskId}>
          <rect x="0" y="0" width="64" height="64" fill="#FFFFFF" />
          <rect x="24.5" y="20.4" width="5.2" height="1.9" rx="0.95" fill="#000000" />
          <rect x="24.5" y="24.0" width="5.2" height="1.9" rx="0.95" fill="#000000" />
          <rect x="24.5" y="27.6" width="5.2" height="1.9" rx="0.95" fill="#000000" />
          <rect x="34.3" y="20.4" width="5.2" height="1.9" rx="0.95" fill="#000000" />
          <rect x="34.3" y="24.0" width="5.2" height="1.9" rx="0.95" fill="#000000" />
          <rect x="34.3" y="27.6" width="5.2" height="1.9" rx="0.95" fill="#000000" />
        </mask>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="16" fill={`url(#${gradId})`} />
      <rect x="25.5" y="14.5" width="13" height="22.5" rx="6.5" fill="#FFFFFF" mask={`url(#${maskId})`} />
      <path
        d="M21.5 29.5C21.5 36.2 26.2 41 32 41C37.8 41 42.5 36.2 42.5 29.5"
        stroke="#FFFFFF"
        strokeWidth="3.4"
        strokeLinecap="round"
      />
      <line x1="32" y1="41" x2="32" y2="47.5" stroke="#FFFFFF" strokeWidth="3.4" strokeLinecap="round" />
      <line x1="25.8" y1="47.5" x2="38.2" y2="47.5" stroke="#FFFFFF" strokeWidth="3.4" strokeLinecap="round" />
      <path
        d="M17.2 23.8C14.3 27.4 14.3 33.8 17.2 37.4"
        stroke="#FFFFFF"
        strokeWidth="3.1"
        strokeLinecap="round"
      />
      <path
        d="M12.2 19.6C8.2 25.4 8.2 35.8 12.2 41.6"
        stroke="#FFFFFF"
        strokeWidth="3.1"
        strokeLinecap="round"
      />
      <path
        d="M46.8 23.8C49.7 27.4 49.7 33.8 46.8 37.4"
        stroke="#FFFFFF"
        strokeWidth="3.1"
        strokeLinecap="round"
      />
      <path
        d="M51.8 19.6C55.8 25.4 55.8 35.8 51.8 41.6"
        stroke="#FFFFFF"
        strokeWidth="3.1"
        strokeLinecap="round"
      />
    </svg>
  );
}