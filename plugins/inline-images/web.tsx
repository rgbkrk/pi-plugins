import {defineFacet} from '@earendil-works/pi-roam/v1';
import {INPUT_ENTRY} from '@earendil-works/pi-roam/v1/harness';
import {AgentConversation,type ImageReference} from '@earendil-works/pi-roam/v1/sessions';
import {createPortal,useAction,useHeld,type ConversationView,type Access} from '@earendil-works/pi-roam/v1/web';
import {composerPart,type ComposerButtonProps} from '@earendil-works/pi-roam/v1/web/transcript';
import {useEffect,useRef,useState,useEffectEvent,Fragment} from 'react';
import {inlineImages} from './plugin.ts';

export default defineFacet((_host,self)=>{
 composerPart(self,{slot:'below',part:inlineImages.id('pictures'),component:Inline});
});
const readView=['view'] as const;
type Reader=Access<typeof AgentConversation,'read'>;
type Preview={key:string;pic:ImageReference;row:Element};
// A script's card already belongs to pi.transcript. Keep its details intact and
// use a portal in the matching row rather than competing for that card.
export function previews(view:ConversationView,root:Element){
 const rows=new Map(Array.from(root.querySelectorAll('[data-row-key]'),el=>[el.getAttribute('data-row-key'),el]));
 const out:Preview[]=[];
 let anchor='';
 for(const entry of view.entries){
  const message=entry.model?.[0] as {toolCallId?:string;timestamp?:number;content?:unknown} |undefined;
  if(entry.kind===INPUT_ENTRY||entry.kind==='pi.user') anchor=`e:${entry.id}`;
  if(entry.kind==='pi.assistant' && message?.timestamp!==undefined){
   const key=`a:${message.timestamp}`;
   if(rows.has(key))anchor=key;
  }
  if(entry.kind!=='pi.tool-result'||!Array.isArray(message?.content))continue;
  const id=message.toolCallId;
  const row=rows.get(`s:${id}`)??rows.get(`c:${id}`)??rows.get(`act:${anchor}`)??rows.get(anchor);
  if(!row)continue;
  for(const pic of message.content as ImageReference[]){
   if(pic.type==='image'&&pic.ref?.kind==='entry'&&/^image\/(png|jpeg|webp|gif|avif|bmp)$/i.test(pic.mimeType))out.push({row,pic,key:JSON.stringify(pic.ref)});
  }
 }
 return out;
}
function Inline({where:{session,conversation}}:ComposerButtonProps){
 const marker=useRef<HTMLSpanElement>(null);
 const hold=useHeld(AgentConversation,session&&conversation?{session,conversation}:undefined,readView);
 const feed=hold.kind==='ready'?hold.held:undefined;
 const view=feed?.data.view as ConversationView|undefined;
 const reader=feed?.can.read;
 const [items,setItems]=useState<Preview[]>([]);
 useEffect(()=>{
  const area=marker.current?.closest('[data-attach-drop]');
  if(!area||!conversation||!view){setItems([]);return;}
  function sync(){
   const root=Array.from(area?.querySelectorAll('[data-transcript]')??[]).find(el=>el.getAttribute('data-transcript')===conversation);
   const next=root&&view?previews(view,root):[];
   setItems(old=>old.length===next.length&&next.every((item,i)=>item.key===old[i]?.key&&item.row===old[i]?.row)?old:next);
  }
  sync();const observer=new MutationObserver(changes=>{if(changes.some(c=>c.type==='attributes'||Array.from(c.addedNodes).some(n=>n instanceof Element&&(n.matches('[data-row-key],[data-transcript]')||n.querySelector('[data-row-key]')))))sync()});
  observer.observe(area,{childList:true,subtree:true,attributes:true,attributeFilter:['data-row-key','data-transcript']});return ()=>observer.disconnect();
 },[conversation,view]);
 return <><span hidden ref={marker}/>{reader&&items.map(({key,row,pic})=><Fragment key={key}>{createPortal(<Picture reader={reader} pic={pic}/>,row)}</Fragment>)}</>;
}
function Picture({reader,pic}:{reader:Reader;pic:ImageReference}){
 const run=useEffectEvent(useAction(reader).overlap);
 const [url,setUrl]=useState('');
 useEffect(()=>{
  let dead=false,src='';
  run(ctx=>reader.image(pic.ref,ctx)).then(result=>{
   if(dead||result.kind==='failed')return;
   src=URL.createObjectURL(new Blob([result.value as Uint8Array<ArrayBuffer>],{type:pic.mimeType}));setUrl(src);
  });return ()=>{dead=true;if(src)URL.revokeObjectURL(src)};
 },[reader,pic]);
 return url?<a href={url} target="_blank" rel="noopener noreferrer" data-inline-image="" style={{display:'block',marginBlock:10}}><img src={url} alt="Tool output — open full size" width={pic.width??undefined} height={pic.height??undefined} style={{display:'block',maxWidth:'100%',height:'auto',borderRadius:8}}/></a>:null;
}
