import type { ButtonHTMLAttributes, ReactNode } from "react";

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  icon: ReactNode;
  active?: boolean;
  showLabel?: boolean;
  hotkey?: string;
}

export function IconButton({
  label,
  icon,
  active = false,
  showLabel = false,
  hotkey,
  className = "",
  ...props
}: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`icon-button ${active ? "is-active" : ""} ${hotkey ? "has-hotkey" : ""} ${className}`.trim()}
      {...props}
    >
      {icon}
      {hotkey && <kbd aria-hidden="true">{hotkey}</kbd>}
      {showLabel ? <span>{label}</span> : null}
    </button>
  );
}
