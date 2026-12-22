import React from "react";
import { clsx } from "clsx";
import { StudioSelect, type StudioSelectOption } from "./StudioSelect";

interface ModelQuantSplitPillProps {
  modelValue: string;
  modelOptions: StudioSelectOption[];
  onModelChange: (value: string) => void;
  quantValue: string;
  quantOptions: StudioSelectOption[];
  onQuantChange: (value: string) => void;
  leadingIcon?: React.ReactNode;
  modelPlaceholder?: string;
  quantPlaceholder?: string;
  quantMenuWidth?: number;
  disabled?: boolean;
  className?: string;
}

export const ModelQuantSplitPill: React.FC<ModelQuantSplitPillProps> = ({
  modelValue,
  modelOptions,
  onModelChange,
  quantValue,
  quantOptions,
  onQuantChange,
  leadingIcon,
  modelPlaceholder = "—",
  quantPlaceholder = "—",
  quantMenuWidth = 150,
  disabled = false,
  className = "",
}) => {
  return (
    <div
      className={clsx(
        "flex items-center h-9 rounded-full border overflow-hidden transition-colors",
        disabled && "opacity-35 pointer-events-none",
        className
      )}
      style={{
        backgroundColor: "var(--bg-input)",
        borderColor: "var(--border-glass)",
      }}
    >
      <StudioSelect
        variant="embedded"
        className="flex-1 min-w-0 h-full"
        value={modelValue}
        options={modelOptions}
        onChange={onModelChange}
        leadingIcon={leadingIcon}
        placeholder={modelPlaceholder}
        disabled={disabled}
      />
      <span className="w-px h-4 shrink-0" style={{ backgroundColor: "var(--border-glass)" }} />
      <StudioSelect
        variant="embedded"
        className="w-[104px] shrink-0 h-full"
        triggerClassName="font-mono text-[11px]"
        minMenuWidth={quantMenuWidth}
        align="right"
        value={quantValue}
        options={quantOptions}
        onChange={onQuantChange}
        placeholder={quantPlaceholder}
        disabled={disabled || quantOptions.length === 0}
      />
    </div>
  );
};
