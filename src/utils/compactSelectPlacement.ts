export interface SelectRect { width:number; left:number; right:number; top:number; bottom:number; }
/** Compact menus match the trigger by default and stay inside the viewport. */
export function compactSelectPlacement(rect: SelectRect, viewportWidth:number, viewportHeight:number, minWidth=0, align:"left"|"right"="left", preferBelow=false) {
  const pad=8, gap=6;
  const width=Math.max(0, Math.round(Math.min(Math.max(rect.width,minWidth),360,Math.max(0,viewportWidth-pad*2))));
  const below=Math.max(0,viewportHeight-rect.bottom-pad-gap), above=Math.max(0,rect.top-pad-gap);
  // With a scrollable list, 120px provides search plus visible options.
  const openUp=below<(preferBelow?120:180) && above>below;
  const maxHeight=Math.floor(Math.min(320,openUp?above:below));
  const left=Math.round(Math.max(pad,Math.min(align==="right"?rect.right-width:rect.left,viewportWidth-width-pad)));
  return {width,left,maxHeight,top:(used:number)=>Math.round(openUp?Math.max(pad,rect.top-gap-Math.min(used,maxHeight)):Math.min(viewportHeight-pad,rect.bottom+gap))};
}

export interface CompactOption {value:string; label:string; subtitle?:string; disabled?:boolean; group?:string;}
export function filterCompactOptions<T extends CompactOption>(options: readonly T[], query:string):T[] {
  const q=query.trim().toLocaleLowerCase();
  return options.filter(o=>!q || [o.label,o.subtitle??"",o.value].some(v=>v.toLocaleLowerCase().includes(q)));
}
export function nextCompactOption(options: readonly CompactOption[], current:number, direction:1|-1):number {
  if(!options.length) return -1;
  for(let n=1;n<=options.length;n++){const i=(current+direction*n+options.length*2)%options.length;if(!options[i].disabled)return i}
  return -1;
}
