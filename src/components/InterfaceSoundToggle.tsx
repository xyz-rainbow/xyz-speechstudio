import React, { useState } from "react";
import { interfaceSoundsEnabled, setInterfaceSoundsEnabled } from "../lib/interfaceSounds";

/** Labels supplied by the host so the component follows the app language. */
export const InterfaceSoundToggle: React.FC<{ label: string }> = ({ label }) => {
  const [enabled, setEnabled] = useState(interfaceSoundsEnabled);
  return <label className="inline-flex items-center gap-2 text-xs">
    <input type="checkbox" checked={enabled} onChange={event => {
      setEnabled(event.target.checked);
      setInterfaceSoundsEnabled(event.target.checked);
    }} />
    {label}
  </label>;
};
