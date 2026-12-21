import React from "react";
import { clsx } from "clsx";

interface GlassCardProps {
  children: React.ReactNode;
  className?: string;
  alertRipple?: boolean;
  translucent?: boolean;
}

export const GlassCard: React.FC<GlassCardProps> = ({
  children,
  className = "",
  alertRipple = false,
  translucent = false,
}) => {
  return (
    <div
      className={clsx(
        "relative rounded-[20px] transition-all duration-300 border",
        translucent ? "glass-card-translucent backdrop-blur-md" : "backdrop-blur-xl",
        alertRipple && "ring-2 ring-rose-500/60 animate-pulse",
        className
      )}
      style={{
        backgroundColor: translucent ? undefined : "var(--bg-surface)",
        borderColor: alertRipple ? "rgba(244, 63, 94, 0.55)" : "var(--border-neon)",
        boxShadow: "var(--glow-card)",
      }}
    >
      {children}
    </div>
  );
};
