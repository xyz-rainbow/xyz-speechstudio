import React from "react";
import { Mic, MicOff, PhoneOff } from "lucide-react";

export interface CallIslandState {
  active: boolean;
  contactName: string;
  timerLabel: string;
  muted: boolean;
  status: "connecting" | "listening" | "thinking" | "speaking" | "closed";
  avatarUrl?: string;
}

interface FloatingCallIslandProps {
  visible: boolean;
  state: CallIslandState;
  onToggleMute: () => void;
  onHangUp: () => void;
  onReturnToCall: () => void;
}

export const FloatingCallIsland: React.FC<FloatingCallIslandProps> = ({
  visible,
  state,
  onToggleMute,
  onHangUp,
  onReturnToCall,
}) => {
  if (!visible || !state.active) return null;

  return (
    <div className="fixed top-2.5 left-1/2 -translate-x-1/2 z-50">
      <div className="flex items-center gap-2 rounded-full border border-emerald-400/40 bg-[#0b0d14]/90 backdrop-blur-xl px-2.5 py-1.5 shadow-2xl">
        <button
          type="button"
          onClick={onReturnToCall}
          className="flex items-center gap-2 pr-1 text-left"
        >
          <span className="relative flex h-2 w-2 shrink-0">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
          </span>
          {state.avatarUrl ? (
            <img
              src={state.avatarUrl}
              alt=""
              className="w-5 h-5 rounded-full object-cover border border-white/20"
            />
          ) : null}
          <span className="text-xs font-semibold text-white max-w-[110px] truncate">
            {state.contactName}
          </span>
          <span className="text-[11px] font-mono text-emerald-300 whitespace-nowrap">
            {state.timerLabel}
          </span>
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleMute();
          }}
          className="w-6 h-6 rounded-full border border-white/15 bg-white/10 flex items-center justify-center text-white hover:bg-white/20 transition-colors"
        >
          {state.muted ? <MicOff className="w-3 h-3 text-rose-300" /> : <Mic className="w-3 h-3" />}
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onHangUp();
          }}
          className="w-6 h-6 rounded-full bg-rose-500 hover:bg-rose-600 flex items-center justify-center text-white transition-colors"
        >
          <PhoneOff className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
};
