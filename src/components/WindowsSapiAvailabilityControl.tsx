import {useState} from "react";

type Props = {baseUrl:string; appDisabled:boolean|undefined; supported:boolean;
  onRefresh:()=>Promise<void>; onAfterChange?:(activeTtsModel:string)=>void; };

export function WindowsSapiAvailabilityControl({baseUrl,appDisabled,supported,onRefresh,onAfterChange}:Props) {
  const [busy,setBusy]=useState(false);
  const [confirm,setConfirm]=useState(false);
  const [message,setMessage]=useState("");
  if (appDisabled === undefined || !supported) return null;
  const enable=appDisabled;
  async function update(enabled:boolean) {
    if (!enabled && !confirm) { setConfirm(true); return; }
    setBusy(true);setMessage("");
    try {
      const endpoint=new URL(baseUrl);
      if (!["127.0.0.1","localhost","[::1]"].includes(endpoint.hostname) || !["http:","https:"].includes(endpoint.protocol))
        throw new Error("Esta opción solo está disponible en la app local.");
      const result=await fetch(new URL("/api/models/windows-sapi5/availability",endpoint),{
        method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({enabled}),
      });
      if(!result.ok) throw new Error("Speech Studio no pudo cambiar la integración.");
      const settings=await result.json();
      if(settingIsValid(settings,enabled)) onAfterChange?.(settings.active_tts_model);
      else throw new Error("La app no confirmó el cambio.");
      await onRefresh();
      setConfirm(false);
    } catch(cause) { setMessage(cause instanceof Error?cause.message:"No se pudo actualizar Windows SAPI."); }
    finally { setBusy(false); }
  }
  return <div className="mt-2 space-y-2">
    {confirm && <p className="text-xs opacity-80">Se quita solo de Speech Studio. Tus voces de Windows se conservan.</p>}
    <button type="button" disabled={busy} onClick={()=>void update(enable)}
      className="rounded-lg border border-white/15 px-3 py-1.5 text-xs disabled:opacity-40">
      {enable?"Restaurar en Speech Studio":confirm?"Confirmar quitar":"Quitar de Speech Studio"}
    </button>
    {confirm && <button type="button" className="ml-2 text-xs" onClick={()=>setConfirm(false)} disabled={busy}>Cancelar</button>}
    {message && <p role="alert" className="text-xs text-rose-300">{message}</p>}
  </div>;
}
function settingIsValid(value:unknown, enabled:boolean): value is {enabled:boolean;active_tts_model:string} {
  return !!value && typeof value==="object" && "enabled" in value && value.enabled===enabled &&
    "active_tts_model" in value && typeof value.active_tts_model==="string";
}
