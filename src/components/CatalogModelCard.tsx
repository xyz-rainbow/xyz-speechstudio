import type { ComponentPropsWithoutRef } from "react";
import { clsx } from "clsx";

export function ttsModelAccentKey(modelId: string): string {
  return ["fish-s2-pro-gguf", "fish-s2-pro-weights"].includes(modelId) ? "fish-s2-pro" : modelId;
}

function accentFor(model: string) {
  let hash = 2166136261;
  for (const char of model) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const hue = (hash >>> 0) % 3600 / 10;
  return { edge: `hsl(${hue} 45% 54%)`, tint: `hsl(${hue} 52% 55% / .14)` };
}

export function CatalogModelCard({ className, accentKey, style, ...props }: ComponentPropsWithoutRef<"div"> & { accentKey?: string }) {
  const accent = accentKey ? accentFor(accentKey) : undefined;
  return <div className={clsx("model-card min-w-0 rounded-2xl border p-3.5", className)} {...props}
    style={accent ? {
      ...style,
      borderInlineStartWidth: 3,
      borderInlineStartColor: accent.edge,
      backgroundImage: `linear-gradient(125deg, ${accent.tint} 0%, transparent 65%)`,
    } : style} />;
}
