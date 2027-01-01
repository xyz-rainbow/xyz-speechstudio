import { clsx } from "clsx";
import { useI18n } from "../i18n";

export type ModelVramFit = "fits" | "tight" | "busy" | "exceeds" | "unknown";
const style: Record<ModelVramFit,string> = {
  fits: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  tight: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  busy: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  exceeds: "border-rose-500/40 bg-rose-500/10 text-rose-300",
  unknown: "border-white/15 bg-white/5 text-current opacity-65",
};

export function ModelVramPill({required,fit}: {required?:number;fit:ModelVramFit}) {
  const {t}=useI18n();
  const amount=required && required>0 ? "~"+(required>=1024?(required/1024).toFixed(1)+" GB":required+" MB") : "VRAM —";
  const label=t("live.gpuFit."+fit)+(required && required>0?" · "+amount+" VRAM":"");
  return <span tabIndex={0} title={label} aria-label={label} className={clsx("shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-mono flex items-center gap-1",style[fit])}><span className="w-1.5 h-1.5 rounded-full bg-current"/>{amount}</span>;
}
