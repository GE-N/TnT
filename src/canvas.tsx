import {createPortal} from 'react-dom';
import {appendVisitStep,isCommittableSelector,moveAboveNavigation,reorderVisitStep} from './inspector-operations.js';
import {FloatingCard,type CardPosition} from './floating-card.js';
import {isEditableTarget,moveInspectorTab} from './inspector-a11y.js';
import {AddStepMenu,RunStatusBadge,VisitStep,type PickerSession} from './visit-steps.js';
import {ScriptEditor,ScriptStepRow,type RunScriptModel} from './run-script-ui.js';
import {anchorForNewScript,anchorTargetsDraft,endAnchorFingerprint,orderedScenarioSteps,runBlockedLabel,SCRUB_FAILED_TEXT,scriptRowView,stepNotRun,TRUST_LOAD_TEXT,type ScriptRecord} from './run-script.js';
import type {ScriptRow} from '../server/run-script-contract.js';
import {YamlEditor} from './yaml-editor.js';
import {RecoveredFields,useWorkspaceDraft} from './workspace-drafts.js';
import {inspectorRunView,type InspectorRunFeed} from './inspector-run-state.js';
import {planCanvasDeletion,type CanvasDeletion,connectVisitAction,connectionVisitActions,freezeVisitOperations,visitOperations,updateVisitOperations,privateVisitOperation,refreshChecks,writeChecks,backControl,canvasTestLabel,connectCanvasAction,appendCanvasConnection,edgeActions,routeVisits,visitChecks,visitScreenId,screenChecks,appendRouteTransition,isAuthored,unusedConnections,removeUnusedConnections,type ScreenCheck} from '../shared/canvas-authoring.js';
import type {ScenarioDetailsProps} from './scenario-details.js';
import {Fragment,cloneElement,isValidElement,useContext,useEffect,useId,useLayoutEffect,useRef,useState,type ReactNode,type MouseEvent,type PointerEvent,type CSSProperties} from 'react';
import type {YAMLReference,CanvasGraph,CanvasTest,CanvasDiagnostic,CanvasResult,CatalogEntry,ScreenNode} from '../server/canvas.js';
import {inspectorWidth,placeInspector,visibleBounds,type InspectorPlacement,type Rect} from './inspector-placement.js';
import type {VersionCanvasPreview} from './ai-versions.js';
import {DRAFT_REVIEW_BAR,edgeInsets,placementForDraft,reservedAiChrome,type Box,type Insets} from './draft-placement.js';
import {edgeLabelBox,screenNodeSteps} from './canvas-node-steps.js';
import {KnowledgeScenarioControl,type KnowledgeMount} from './knowledge-sheet.js';
import {closePanel,openPanel,useSidePanels} from './side-panels.js';
import {UnusedConnectionsSheet} from './unused-connections-sheet.js';
import {BindPanel, type BindUpdate} from './bind-panel.js';
import {flowElementSteps, type ElementSelector} from './bind-targets.js';
const runLockReason='Unavailable while the scenario is running.';

export const emptyCanvas=():CanvasGraph=>({screens:[],edges:[],paths:[]});
export type DraftOverlay={nodes:{key:string;title:string;x:number;y:number;steps:{text:string;specified:boolean}[]}[];edges:{from:string;to:string;label:string}[];anchors:{key:string;x:number;y:number}[];existing:{screenId:string;key:string;steps:{text:string;specified:boolean}[]}[];settled?:boolean};
const DRAFT_CHROME='.workspace-manager,.scenario-sequence-bar,.device-toolbar,.canvas-toolbar,.ai-launch,.ai-flow-field,.ai-capsule,.floating-inspector,.ai-versions-sheet,.knowledge-sheet,.settings-sheet,.scenario-details-panel,.workspace-advanced,.report-tools,.launch-tools,.screenshot-tools,.script-editor,.canvas-route-bar,.run-error-toast';
function elementBoxes(viewport:Box,selector:string):Box[]{
 if(typeof document==='undefined')return [];
 const boxes:Box[]=[];
 for(const element of document.querySelectorAll<HTMLElement>(selector)){
  if(element.closest('.canvas-surface'))continue;
  if(element.hidden||element.getAttribute('aria-hidden')==='true'||element.getAttribute('data-inspector-yielded')==='true'||element.style.visibility==='hidden')continue;
  const rect=element.getBoundingClientRect();
  if(rect.width<8||rect.height<8)continue;
  if(rect.right<viewport.left||rect.left>viewport.right||rect.bottom<viewport.top||rect.top>viewport.bottom)continue;
  boxes.push({left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom});
 }
 return boxes;
}
function draftObstacles(viewport:Box){
 const reserved=reservedAiChrome(viewport,elementBoxes(viewport,'.ai-launch,.ai-flow-field,.ai-capsule'));
 return {obstacles:[...elementBoxes(viewport,DRAFT_CHROME),reserved],reserved};
}
function readViewport(node:HTMLElement|null){
 if(!node)return;
 const rect=node.getBoundingClientRect();
 const width=rect.width>=40?rect.width:node.clientWidth;
 const height=rect.height>=40?rect.height:node.clientHeight;
 if(width<40||height<40)return;
 return {left:rect.width>=40?rect.left:0,top:rect.height>=40?rect.top:0,width,height,scrollLeft:node.scrollLeft||0,scrollTop:node.scrollTop||0};
}
const DRAFT_CHIP=36;
function draftCardHeight(steps:number){return Math.max(120,56+steps*24);}
function DraftOverlayLayer({overlay,zoom,onMove}:{overlay:DraftOverlay;zoom:number;onMove?:(key:string,x:number,y:number)=>void}){
 const points=new Map<string,{x:number;y:number}>();
 for(const anchor of overlay.anchors)points.set(anchor.key,anchor);
 for(const node of overlay.nodes)points.set(node.key,node);
 const boxes=overlay.nodes;
 const minX=boxes.length?Math.min(...boxes.map(node=>node.x)):0;
 const minY=boxes.length?Math.min(...boxes.map(node=>node.y)):0;
 const maxX=boxes.length?Math.max(...boxes.map(node=>node.x)):0;
 const maxBottom=boxes.length?Math.max(...boxes.map(node=>node.y+draftCardHeight(node.steps.length))):0;
 const zone=boxes.length?{left:minX-12,top:minY-DRAFT_CHIP,width:maxX+250+12-(minX-12),height:maxBottom+12-(minY-DRAFT_CHIP)}:undefined;
 const height=Math.max(1650,...overlay.nodes.map(node=>node.y+draftCardHeight(node.steps.length)+40),...overlay.anchors.map(anchor=>anchor.y+220));
 const drag=useRef<{key:string;x:number;y:number;clientX:number;clientY:number}|undefined>(undefined);
 const clampX=(value:number)=>Math.max(0,Math.min(2400,value));
 const clampY=(value:number)=>Math.max(0,Math.min(1400,value));
 function startDrag(event:PointerEvent<HTMLElement>,key:string,x:number,y:number){if(!onMove||event.button!==0)return;event.stopPropagation();if(typeof event.currentTarget.setPointerCapture==='function')event.currentTarget.setPointerCapture(event.pointerId);drag.current={key,x,y,clientX:event.clientX,clientY:event.clientY};}
 function dragMove(event:PointerEvent<HTMLElement>,key:string){const current=drag.current;if(!current||current.key!==key||!onMove)return;onMove(key,clampX(current.x+(event.clientX-current.clientX)/zoom),clampY(current.y+(event.clientY-current.clientY)/zoom));}
 function endDrag(){drag.current=undefined;}
 return <>
  {zone&&<div className="ai-draft-zone" data-testid="ai-draft-zone" style={{left:zone.left,top:zone.top,width:zone.width,height:zone.height}} aria-hidden="true"><span className="ai-draft-chip" data-testid="ai-draft-chip">✦ Draft</span></div>}
  <svg className="ai-draft-lines" width="2700" height={height} aria-hidden="true">{overlay.edges.map(edge=>{
   const from=points.get(edge.from);const to=points.get(edge.to);if(!from||!to)return null;
   const start=[from.x+258,from.y+58];const end=[to.x-8,to.y+58];const middle=(start[0]+end[0])/2;const box=edgeLabelBox({x:start[0],y:start[1]},{x:end[0],y:end[1]});
   return <g key={edge.from+'>'+edge.to}><path d={`M${start[0]},${start[1]} C${middle},${start[1]} ${middle},${end[1]} ${end[0]},${end[1]}`} fill="none"/><foreignObject x={box.x} y={box.y} width={box.width} height={box.height}><div className="ai-draft-edge">{edge.label}</div></foreignObject></g>;
  })}</svg>
  {overlay.nodes.map(node=><article key={node.key} className={'ai-draft-node'+(onMove?' is-draggable':'')} data-testid="ai-draft-screen" data-draft-screen={node.key} style={{left:node.x,top:node.y}} tabIndex={onMove?0:-1} aria-label={'Draft screen '+node.title} onPointerDown={event=>startDrag(event,node.key,node.x,node.y)} onPointerMove={event=>dragMove(event,node.key)} onPointerUp={endDrag} onPointerCancel={endDrag} onKeyDown={event=>{const vectors:Record<string,[number,number]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};const direction=vectors[event.key];if(!direction||!onMove)return;event.preventDefault();const amount=event.shiftKey?40:10;onMove(node.key,clampX(node.x+direction[0]*amount),clampY(node.y+direction[1]*amount));}}><p>{node.title}</p><ol className="ai-draft-steps">{node.steps.map((step,index)=><li key={index} data-testid="ai-draft-step" className={step.specified?'is-specified':undefined}>{step.text}</li>)}</ol></article>)}
 </>;
}
function VersionPreviewLayer({preview}:{preview:VersionCanvasPreview}){
 const screens=preview.projection.screens;
 const minX=screens.length?Math.min(...screens.map(screen=>screen.x)):40;
 const minY=screens.length?Math.min(...screens.map(screen=>screen.y)):40;
 const points=new Map(screens.map(screen=>[screen.key,screen]));
 const height=Math.max(1650,...screens.map(screen=>screen.y+240));
 return <>
  <div className="ai-version-pill" data-testid="ai-version-viewing" role="status" style={{left:minX,top:Math.max(8,minY-52)}}>{preview.viewingLabel}</div>
  <div className="ai-version-preview" data-testid="ai-version-preview">
   <svg className="ai-version-lines" width="2700" height={height} aria-hidden="true">{preview.projection.edges.map(edge=>{
    const from=points.get(edge.from);const to=points.get(edge.to);if(!from||!to)return null;
    const start=[from.x+258,from.y+58];const end=[to.x-8,to.y+58];const middle=(start[0]+end[0])/2;
    return <g key={edge.from+'>'+edge.to}><path d={`M${start[0]},${start[1]} C${middle},${start[1]} ${middle},${end[1]} ${end[0]},${end[1]}`} fill="none" stroke="#0a84ff" strokeWidth="1.6"/><foreignObject x={middle-90} y={Math.max(4,(start[1]+end[1])/2-18)} width="180" height="36"><div className="ai-version-edge">{edge.label}</div></foreignObject></g>;
   })}</svg>
   {screens.map(screen=><article key={screen.key} className="ai-version-node" data-testid="ai-version-screen" data-version-screen={screen.key} style={{left:screen.x,top:screen.y}}><p>{screen.title}</p>{!!screen.steps.length&&<ol>{screen.steps.map((step,index)=><li key={index}>{step}</li>)}</ol>}</article>)}
  </div>
 </>;
}
const identity=()=>crypto.randomUUID();
const NEW_SCREEN='__new_screen__';
const MISSING_DESTINATION='__missing_destination__';
function DeleteIcon(){return <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/></svg>;}
function ClearDestinationDialog({title,visits,disabled,onConfirm,onCancel}:{title:string;visits:string[];disabled:boolean;onConfirm:()=>void;onCancel:()=>void}){
 const cancel=useRef<HTMLButtonElement>(null);
 useLayoutEffect(()=>{cancel.current?.focus({preventScroll:true});},[]);
 return <div role="alertdialog" aria-label="Remove destination link" aria-modal="true" className="notice canvas-delete-dialog" onKeyDown={event=>{if(event.key==='Escape')onCancel();}}>
  <p>Remove the link to {title}?</p>
  {!!visits.length&&<p>This removes {visits.join(', ')}.</p>}
  <button disabled={disabled} onClick={onConfirm}>Remove link</button>
  <button ref={cancel} onClick={onCancel}>Cancel</button>
 </div>;
}
function DestinationSelect({name,graph,value,onChange,onCreate,unresolved=false}:{unresolved?:boolean;name:string;graph:CanvasGraph;value:string;onChange:(to:string)=>void;onCreate:(title:string)=>void}){
 const [creating,setCreating]=useState(false);const [title,setTitle]=useState('');const field=useRef<HTMLInputElement>(null);
 useEffect(()=>{if(creating)field.current?.focus();},[creating]);
 function choose(next:string){if(next===NEW_SCREEN){setCreating(true);setTitle('');return;}setCreating(false);onChange(next);}
 function commit(){const next=title.trim();if(!next)return;setCreating(false);setTitle('');onCreate(next);}
 return <div className="destination-select">
  <p className="field-hint">Destination</p>
  <select aria-label={name+' destination'} value={creating?NEW_SCREEN:unresolved?MISSING_DESTINATION:value} onChange={event=>choose(event.target.value)}>
   {unresolved&&<option value={MISSING_DESTINATION} disabled>Choose destination screen</option>}
   <option value="">Stays on this screen</option>
   {graph.screens.map(screen=><option key={screen.id} value={screen.id}>{screen.title}</option>)}
   <option value={NEW_SCREEN}>+ New screen…</option>
  </select>
  {creating&&<input ref={field} aria-label="New screen title" placeholder="Screen title" maxLength={120} value={title} onChange={event=>setTitle(event.target.value)} onKeyDown={event=>{
   if(event.key==='Escape'){event.preventDefault();setCreating(false);setTitle('');}
   if(event.key==='Enter'){event.preventDefault();commit();}
  }}/>}
 </div>;
}
function draftNavigationAction():CanvasTest{return {id:identity(),label:'Tap action',role:'action',reference:{kind:'step',file:'flow.yaml',index:0,fingerprint:'draft'},tap:{target:'text',match:'exact',value:''}};}
function draftScreenCheck():CanvasTest{return {id:identity(),label:'Screen check',role:'assertion',reference:{kind:'step',file:'flow.yaml',index:0,fingerprint:'draft'},check:{visibility:'visible',target:'text',match:'exact',value:''}};}
function NodeInfo({screen,disabled,error,onImage,onRemove,onClose}:{screen:ScreenNode;disabled:boolean;error:string;onImage:(file?:File)=>void;onRemove:()=>void;onClose:()=>void}){
 const dialog=useRef<HTMLElement>(null);
 useEffect(()=>{
  const previous=document.activeElement as HTMLElement|null;
  dialog.current?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus();
  return()=>{const node=Array.from(document.querySelectorAll<HTMLElement>('[data-screen-id]')).find(node=>node.dataset.screenId===screen.id);(node??(previous?.isConnected?previous:undefined))?.focus();};
 },[screen.id]);
 return <div className="node-info-backdrop" onPointerDown={event=>{if(event.target===event.currentTarget)onClose();}}><section ref={dialog} className="node-info-popup" role="dialog" aria-modal="true" aria-label={'Node info for '+screen.title} onKeyDown={event=>{
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onClose();}
  if(event.key==='Tab'){
   const controls=Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)'));
   const first=controls[0];const last=controls.at(-1);
   if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
  }
 }}><div className="label-row"><h3>Node info · {screen.title}</h3><button className="text-button" onClick={onClose} aria-label="Close node info">Close</button></div>
 <label>Reference screenshot<input type="file" accept="image/png,image/jpeg" disabled={disabled} onChange={event=>onImage(event.target.files?.[0])}/></label>
 <p className="field-hint">Optional PNG or JPEG, up to 250 KB. Reference images describe a screen.</p>
 {screen.referenceScreenshot&&<><img className="node-info-reference" src={screen.referenceScreenshot} alt={'Reference for '+screen.title}/><button className="confirm" disabled={disabled} onClick={onRemove}>Remove reference image</button></>}
 {error&&<p className="notice error" role="alert">{error}</p>}
 </section></div>;
}
const referenceLabel=(reference:YAMLReference)=>reference.kind==='setup'?'Setup · '+reference.file:reference.kind==='handler'?`Handler ${reference.actionId} · before step ${(reference.index??0)+1} · ${reference.file}`:reference.kind==='flow'?reference.file:`step ${(reference.index??0)+1}`;
export type CanvasInspection={kind:'visit'|'occurrence'|'transition';id:string};
const rectOf=(element:Element):Rect=>{const {left,top,width,height}=element.getBoundingClientRect();return {left,top,width,height};};
const focusableSelector='button:not(:disabled),select:not(:disabled),input:not(:disabled),textarea:not(:disabled),summary,[tabindex]:not([tabindex="-1"])';
export function CanvasBoard({onInspect,graph,pathId,result,onMove,onSelect,selected,renderChecks,renderInspector,inspectorNote,onCloseInspector,highlightedEdgeId,onDelete,onRename,onAdd,onRun,onInfo,onAppend,onRemoveCapture,initialView,onViewportChange,inspectorYielded=false,draftOverlay,draftReview,onDraftPlace,onDraftMove,versionPreview,hideInspector=false,onViewYaml,viewYamlLocked=false,onUnusedConnections,unusedLocked=false}: {onInspect?:(selection:CanvasInspection)=>void;onAppend?:(id:string)=>void;onInfo?:(id:string)=>void;graph:CanvasGraph;pathId?:string;result?:CanvasResult;onMove?:(id:string,x:number,y:number)=>void;onSelect?:(id:string)=>void;selected?:string;renderChecks?:(screenId:string)=>ReactNode;renderInspector?:(screenId:string)=>ReactNode;inspectorNote?:string;onCloseInspector?:()=>void;highlightedEdgeId?:string;onDelete?:(id:string)=>void;onRename?:(id:string,title:string)=>void;onAdd?:(x:number,y:number)=>void;onRun?:()=>void;onRemoveCapture?:(id:string)=>void;initialView?:{zoom?:number;scrollLeft?:number;scrollTop?:number};onViewportChange?:(view:{zoom:number;scrollLeft:number;scrollTop:number})=>void;inspectorYielded?:boolean;draftOverlay?:DraftOverlay;draftReview?:ReactNode;onDraftPlace?:(positions:Record<string,{x:number;y:number}>)=>void;onDraftMove?:(key:string,x:number,y:number)=>void;versionPreview?:VersionCanvasPreview;hideInspector?:boolean;onViewYaml?:(opener:HTMLElement|null)=>void;viewYamlLocked?:boolean;onUnusedConnections?:()=>void;unusedLocked?:boolean}){
 const [zoom,setZoom]=useState(()=>Math.max(.4,Math.min(1.4,typeof initialView?.zoom==='number'?initialView.zoom:.85)));
 const [contextMenu,setContextMenu]=useState<{left:number;top:number;x:number;y:number;screenId?:string}>();
 const menu=useRef<HTMLDivElement>(null);const menuClamps=useRef(0);
 const contextTarget=useRef<HTMLElement|null>(null);
 const recoveredFields=useContext(RecoveredFields);
 const consumedRecovery=useRef(new Set<string>());
 const renameToken=useRef(1);
 const titleInput=useRef<HTMLInputElement>(null);
 const returnFocusId=useRef<string|undefined>(undefined);
 const closingRename=useRef(false);
 const [rename,setRename]=useState<{id:string;draft:string;token:number}|undefined>(()=>{
  if(!onRename)return;
  for(const screen of graph.screens){
   const key='screen-title:'+screen.id;const draft=recoveredFields[key];
   if(draft===undefined)continue;
   consumedRecovery.current.add(key);
   return {id:screen.id,draft,token:1};
  }
 });
 const renameTitle=graph.screens.find(screen=>screen.id===rename?.id)?.title;
 const recoveredTitle=rename?recoveredFields['screen-title:'+rename.id]:undefined;
 useWorkspaceDraft(!!onRename&&!!rename&&renameTitle!==undefined&&rename.draft!==renameTitle,rename?'screen-title:'+rename.id:undefined,rename?.draft);
 useLayoutEffect(()=>{
  if(!onRename||rename)return;
  for(const screen of graph.screens){
   const key='screen-title:'+screen.id;
   if(consumedRecovery.current.has(key))continue;
   const draft=recoveredFields[key];
   if(draft===undefined)continue;
   consumedRecovery.current.add(key);renameToken.current+=1;
   setRename({id:screen.id,draft,token:renameToken.current});
   return;
  }
 },[onRename,graph.screens,recoveredFields,rename]);
 useLayoutEffect(()=>{
  if(!rename||renameTitle===undefined)return;
  setRename(current=>{
   if(!current||current.id!==rename.id)return current;
   if(current.draft!==renameTitle&&recoveredTitle!==undefined&&current.draft===recoveredTitle)return current;
   return current.draft===renameTitle?current:{...current,draft:renameTitle};
  });
 },[renameTitle,recoveredTitle,rename?.id]);
 useEffect(()=>{
  if(!contextMenu)return;
  menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  function dismiss(event:Event){if(event.type==='pointerdown'&&menu.current?.contains(event.target as Node))return;setContextMenu(undefined);}
  function escape(event:KeyboardEvent){if(event.key==='Escape'){event.preventDefault();setContextMenu(undefined);contextTarget.current?.focus();}}
  document.addEventListener('pointerdown',dismiss);document.addEventListener('keydown',escape);window.addEventListener('resize',dismiss);window.addEventListener('scroll',dismiss,true);
  return()=>{document.removeEventListener('pointerdown',dismiss);document.removeEventListener('keydown',escape);window.removeEventListener('resize',dismiss);window.removeEventListener('scroll',dismiss,true);};
 },[contextMenu]);
 useLayoutEffect(()=>{
  const node=menu.current;
  if(!contextMenu||!node){menuClamps.current=0;return;}
  const rect=node.getBoundingClientRect();
  if(!(rect.width>0)||!(rect.height>0))return;
  const margin=8;
  let dx=0,dy=0;
  if(rect.left<margin)dx=margin-rect.left;
  else if(rect.right>window.innerWidth-margin)dx=window.innerWidth-margin-rect.right;
  if(rect.top<margin)dy=margin-rect.top;
  else if(rect.bottom>window.innerHeight-margin)dy=window.innerHeight-margin-rect.bottom;
  if(!dx&&!dy){menuClamps.current=0;return;}
  if(menuClamps.current>=3)return;
  menuClamps.current+=1;
  setContextMenu(current=>current?{...current,left:current.left+dx,top:current.top+dy}:current);
 },[contextMenu]);
 function openMenu(event:{preventDefault():void;stopPropagation():void;currentTarget:HTMLElement;clientX?:number;clientY?:number},screenId?:string){
  if(screenId?!onDelete&&!onInfo&&!onAppend&&!onRename:!onAdd&&!onRun&&!onViewYaml&&!onUnusedConnections)return;
  event.preventDefault();event.stopPropagation();
  const bounds=surface.current!.getBoundingClientRect();
  const target=event.currentTarget.getBoundingClientRect();
  const left=event.clientX||target.left+20;const top=event.clientY||target.top+20;
  const menuHeight=20+40*(screenId?[onAppend,onRename,onInfo,onDelete]:[onAdd,onRun,onViewYaml,onUnusedConnections]).filter(Boolean).length;
  contextTarget.current=event.currentTarget;
  setContextMenu({screenId,left:Math.max(8,Math.min(window.innerWidth-188,left)),top:Math.max(8,Math.min(window.innerHeight-menuHeight,top)),x:Math.max(0,Math.min(2400,(left-bounds.left)/zoom)),y:Math.max(0,Math.min(1400,(top-bounds.top)/zoom))});
 }

 const surface=useRef<HTMLDivElement>(null);const [nodeHeights,setNodeHeights]=useState<Record<string,number>>({});
 useEffect(()=>{
  if(typeof ResizeObserver==='undefined')return;
  const observer=new ResizeObserver(entries=>{setNodeHeights(previous=>{const next={...previous};let changed=false;for(const entry of entries){const id=(entry.target as HTMLElement).dataset.screenId!;const height=entry.borderBoxSize[0]?.blockSize??entry.contentRect.height+2;if(next[id]!==height){next[id]=height;changed=true;}}return changed?next:previous;});});
  surface.current?.querySelectorAll('[data-screen-id]').forEach(element=>observer.observe(element));
  return()=>observer.disconnect();
 },[graph.screens]);
 const viewportRef=useRef<HTMLDivElement>(null);
 const skipViewportReport=useRef(true);
 useEffect(()=>{
  const node=viewportRef.current;
  if(initialView){if(node){node.scrollLeft=initialView.scrollLeft??0;node.scrollTop=initialView.scrollTop??0;}}
  else if(node&&graph.screens.length&&node.clientWidth>40&&node.clientHeight>40){
   const maxX=Math.max(...graph.screens.map(screen=>screen.x+280),1);
   const maxY=Math.max(...graph.screens.map(screen=>screen.y+220),1);
   setZoom(Math.max(.4,Math.min(1.4,Math.round(Math.min(node.clientWidth/maxX,node.clientHeight/maxY)*100)/100)));
  }
 },[]);
 useEffect(()=>{
  if(skipViewportReport.current){skipViewportReport.current=false;return;}
  const node=viewportRef.current;
  onViewportChange?.({zoom,scrollLeft:node?.scrollLeft??0,scrollTop:node?.scrollTop??0});
 },[zoom]);
 const boardHeight=Math.max(1650,...graph.screens.map(screen=>screen.y+(nodeHeights[screen.id]??200)+120),...(draftOverlay?.nodes.map(node=>node.y+280)??[]),...(versionPreview?.projection.screens.map(screen=>screen.y+280)??[]));const marker=useId().replaceAll(':','');
 const graphRef=useRef(graph);graphRef.current=graph;
 const placeRef=useRef(onDraftPlace);placeRef.current=onDraftPlace;
 const viewportChangeRef=useRef(onViewportChange);viewportChangeRef.current=onViewportChange;
 const placedFor=useRef('');
 const [layoutEpoch,setLayoutEpoch]=useState(0);
 const draftKey=draftOverlay?.nodes.map(node=>node.key).join('\0')??'';
 useEffect(()=>{
  const node=viewportRef.current;
  if(!node||typeof ResizeObserver==='undefined')return;
  const observer=new ResizeObserver(()=>setLayoutEpoch(value=>value+1));
  observer.observe(node);
  return()=>observer.disconnect();
 },[]);
 useLayoutEffect(()=>{
  const node=viewportRef.current;
  const read=readViewport(node);
  if(!draftKey)placedFor.current='';
  if(!read)return;
  const viewportBox={left:read.left,top:read.top,right:read.left+read.width,bottom:read.top+read.height};
  const chrome=draftObstacles(viewportBox);
  const insets=edgeInsets(viewportBox,chrome.obstacles);
  const rounded={top:Math.round(insets.top),right:Math.round(insets.right),bottom:Math.round(insets.bottom),left:Math.round(insets.left)};
  let scrollLeft=read.scrollLeft;
  let scrollTop=read.scrollTop;
  if(draftOverlay&&draftKey&&!draftOverlay.settled&&placeRef.current&&placedFor.current!==draftKey){
   const placed=placementForDraft({existing:graphRef.current.screens.map(screen=>({x:screen.x,y:screen.y})),count:draftOverlay.nodes.length,zoom,viewport:{width:read.width,height:read.height,scrollLeft,scrollTop},insets:rounded,reserved:[chrome.reserved],origin:{left:read.left,top:read.top}});
   if(placed.positions.length===draftOverlay.nodes.length){
    placedFor.current=draftKey;
    placeRef.current(Object.fromEntries(draftOverlay.nodes.map((item,index)=>[item.key,placed.positions[index]!])));
    if(node&&(Math.abs((node.scrollLeft||0)-placed.scrollLeft)>1||Math.abs((node.scrollTop||0)-placed.scrollTop)>1)){
     node.scrollLeft=placed.scrollLeft;node.scrollTop=placed.scrollTop;
     scrollLeft=node.scrollLeft||placed.scrollLeft;scrollTop=node.scrollTop||placed.scrollTop;
     viewportChangeRef.current?.({zoom,scrollLeft,scrollTop});
    }
   }
  }else if(draftOverlay?.settled)placedFor.current=draftKey;
 },[draftKey,draftOverlay,draftOverlay?.settled,zoom,layoutEpoch]);
 const drag=useRef<{id:string;x:number;y:number;clientX:number;clientY:number}|undefined>(undefined);
 const emptyClick=useRef<{x:number;y:number}|undefined>(undefined);
 function startDrag(event:PointerEvent<HTMLElement>,id:string,x:number,y:number){if(!onMove||event.button!==0)return;if(typeof event.currentTarget.setPointerCapture==='function')event.currentTarget.setPointerCapture(event.pointerId);drag.current={id,x,y,clientX:event.clientX,clientY:event.clientY};}
 function dragMove(event:PointerEvent<HTMLElement>,id:string){const current=drag.current;if(!current||current.id!==id)return;onMove?.(id,Math.max(0,Math.min(2400,current.x+(event.clientX-current.clientX)/zoom)),Math.max(0,Math.min(1400,current.y+(event.clientY-current.clientY)/zoom)));}
 function endDrag(){drag.current=undefined;}
 const route=graph.paths.find(path=>path.id===pathId);const visits=route?routeVisits(graph,route):[];const selectedEdges=new Set(route?.edgeIds??[]);
 const selectedScreens=new Set(graph.edges.filter(edge=>selectedEdges.has(edge.id)).flatMap(edge=>[edge.from,edge.to]));
 if(route?.screenId)selectedScreens.add(route.screenId);
 function color(status?:string){return status==='passed'?'var(--success)':status==='failed'?'var(--danger)':status==='skipped'?'var(--warning)':'var(--accent)';}
 const inspected=renderInspector&&selected?graph.screens.find(screen=>screen.id===selected):undefined;
 const card=useRef<HTMLElement>(null);const focusInspector=useRef('');
 const [overflow,setOverflow]=useState(false);
 useLayoutEffect(()=>{const element=card.current;if(!element){setOverflow(false);return;}const update=()=>setOverflow(element.scrollHeight>element.clientHeight+1);update();const observer=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(update);observer?.observe(element);const mutation=new window.MutationObserver(update);mutation.observe(element,{childList:true,subtree:true});return()=>{observer?.disconnect();mutation.disconnect();};},[inspected?.id,graph]);
 const [placement,setPlacement]=useState<InspectorPlacement>();const [,relayout]=useState(0);
 const screenElement=(id:string)=>Array.from(surface.current?.querySelectorAll<HTMLElement>('[data-screen-id]')??[]).find(node=>node.dataset.screenId===id);
 useEffect(()=>{
  if(!inspected)return;
  const update=()=>relayout(value=>value+1);
  window.addEventListener('resize',update);window.addEventListener('scroll',update,true);document.addEventListener('toggle',update,true);
  const observer=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(update);if(card.current)observer?.observe(card.current);
  return()=>{window.removeEventListener('resize',update);window.removeEventListener('scroll',update,true);document.removeEventListener('toggle',update,true);observer?.disconnect();};
 },[inspected?.id]);
 useLayoutEffect(()=>{
  const node=inspected&&screenElement(inspected.id);
  if(!inspected||!node||!card.current||!viewportRef.current){setPlacement(undefined);return;}
  const bounds=visibleBounds(rectOf(viewportRef.current),{width:window.innerWidth,height:window.innerHeight});
  if(viewportRef.current.closest('.workbench')){const bottom=Math.min(bounds.top+bounds.height,window.innerHeight-88);bounds.top=Math.max(bounds.top,156);bounds.height=Math.max(0,bottom-bounds.top);}
  const rects=(elements:Element[])=>elements.map(rectOf).filter(rect=>rect.width>0&&rect.height>0);
  // Right sheets are wide obstacles, same as the panels above, so Node details does not cover one during a transition.
  const controls=rects(Array.from(document.querySelectorAll('.workbench .device-toolbar[open],.workbench .scenario-details-panel,.workbench .workspace-advanced[open]:not([hidden]),.workbench .report-tools[open],.workbench .workspace-management-surface,.workbench .canvas-inspectors,.workbench .draft-banner,.workbench .canvas-editor>.notice,.workbench .go-to-issue,.workbench>main>.notice,.workbench .scenario-panel>.notice,.workbench .run-error-toast,.ai-versions-sheet,[data-side-sheet]')));
  // Bottom dock: raise the floor. Do not treat it as a full-height side panel.
  const aiField=rects(Array.from(document.querySelectorAll('.workbench .ai-flow-field')));
  for(const field of aiField){const limit=field.top-12;if(limit<bounds.top+bounds.height)bounds.height=Math.max(0,limit-bounds.top);}
  for(const control of controls){
   if(control.width<260||control.height<44||control.left+control.width<=bounds.left||control.left>=bounds.left+bounds.width)continue;
   const leftSpace=control.left-bounds.left-12;const rightSpace=bounds.left+bounds.width-control.left-control.width-12;
   if(rightSpace>=leftSpace&&rightSpace>=inspectorWidth+16){bounds.left=control.left+control.width+12;bounds.width=rightSpace;}
   else if(leftSpace>=inspectorWidth+16)bounds.width=leftSpace;
  }
  const edges=Array.from(surface.current!.querySelectorAll<SVGGElement>('[data-edge-id]'));const highlightedEdge=edges.find(edge=>edge.dataset.highlighted==='true');
  const origin=rectOf(surface.current!);const line=highlightedEdge?.querySelector('path');
  const segment=line&&typeof line.getTotalLength==='function'?Array.from({length:17},(_,index)=>line.getPointAtLength(line.getTotalLength()*index/16)).map(point=>({left:origin.left+point.x*zoom-4,top:origin.top+point.y*zoom-4,width:8,height:8})):[];
  const next=placeInspector({anchor:rectOf(node),size:{width:inspectorWidth,height:card.current.scrollHeight},bounds,
   screens:rects(Array.from(surface.current!.querySelectorAll('[data-screen-id]')).filter(item=>item!==node)),
   labels:rects(edges.filter(edge=>edge!==highlightedEdge).flatMap(edge=>Array.from(edge.querySelectorAll('.transition-label')))),
   highlighted:[...controls,...aiField,...rects(Array.from(highlightedEdge?.querySelectorAll('.transition-label')??[])),...segment]});
  setPlacement(previous=>previous&&previous.left===next.left&&previous.top===next.top&&previous.maxHeight===next.maxHeight&&previous.side===next.side&&previous.clamped===next.clamped?previous:next);
 });
 useEffect(()=>{
  if(!inspected||focusInspector.current!==inspected.id||!card.current)return;
  focusInspector.current='';
  (card.current.querySelector<HTMLElement>('.visit-section-heading')??card.current.querySelector<HTMLElement>('.floating-inspector-body '+focusableSelector.split(',').join(',.floating-inspector-body '))??card.current.querySelector<HTMLElement>(focusableSelector))?.focus();
 });
 useLayoutEffect(()=>{
  if(rename){
   closingRename.current=false;
   const input=titleInput.current;
   if(!input)return;
   input.focus({preventScroll:true});
   input.setSelectionRange(0,input.value.length);
   return;
  }
  const id=returnFocusId.current;
  if(!id)return;
  returnFocusId.current=undefined;
  closingRename.current=false;
  screenElement(id)?.querySelector<HTMLButtonElement>('.screen-node-heading')?.focus({preventScroll:true});
 },[rename?.token]);
 function beginRename(id:string){
  const screen=graph.screens.find(item=>item.id===id);
  if(!screen||!onRename)return;
  renameToken.current+=1;
  closingRename.current=false;
  setRename(current=>current?.id===id?{...current,token:renameToken.current}:{id,draft:screen.title,token:renameToken.current});
 }
 function finishRename(save:boolean,raw?:string){
  if(closingRename.current||!rename)return;
  closingRename.current=true;
  const next=(raw??rename.draft).trim();
  const screen=graph.screens.find(item=>item.id===rename.id);
  if(save&&screen&&next&&next!==screen.title)onRename?.(rename.id,next);
  returnFocusId.current=rename.id;
  setRename(undefined);
 }
 function closeInspector(){
  const node=inspected&&screenElement(inspected.id);
  onCloseInspector?.();
  (node?.tabIndex===0?node:node?.querySelector<HTMLElement>('.screen-node-heading'))?.focus();
 }
 function emptyCanvasTarget(target:EventTarget|null){if(!target||!('classList' in target))return false;const element=target as Element;return element.classList.contains('canvas-surface')||!!element.closest('.canvas-lines');}
 function armEmptyClick(event:PointerEvent<HTMLElement>){emptyClick.current=undefined;if(event.button!==0||contextMenu||hideInspector||!inspected||!emptyCanvasTarget(event.target))return;emptyClick.current={x:event.clientX,y:event.clientY};}
 function finishEmptyClick(event:PointerEvent<HTMLElement>){const start=emptyClick.current;emptyClick.current=undefined;if(!start||event.button!==0||!emptyCanvasTarget(event.target)||Math.hypot(event.clientX-start.x,event.clientY-start.y)>4)return;closeInspector();}
 return <div className="canvas-board-wrap"><div className="canvas-toolbar" role="toolbar" aria-label="Canvas zoom"><span>Drag screen headers or captures · scroll to pan{onAdd&&' · Right-click for node options'}</span><button onClick={()=>setZoom(value=>Math.max(.4,value-.1))} aria-label="Zoom out"><svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M5 12h14"/></svg></button><span>{Math.round(zoom*100)}%</span><button onClick={()=>setZoom(value=>Math.min(1.4,value+.1))} aria-label="Zoom in"><svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M5 12h14M12 5v14"/></svg></button><button onClick={()=>setZoom(.85)} aria-label="Reset zoom" title="Reset zoom"><svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 4v6h-6"/><path d="M20 10a8 8 0 1 0-2 8"/></svg></button></div>
 <div className="canvas-viewport" ref={viewportRef} onScroll={event=>{const node=event.currentTarget;onViewportChange?.({zoom,scrollLeft:node.scrollLeft,scrollTop:node.scrollTop});}} role="region" aria-label={result?'Executed screen canvas':'Screen test canvas'}><div style={{width:2700*zoom,height:boardHeight*zoom}}><div className="canvas-surface" tabIndex={onAdd||onRun||onViewYaml||onUnusedConnections?0:undefined} onPointerDown={armEmptyClick} onPointerUp={finishEmptyClick} onPointerCancel={()=>{emptyClick.current=undefined;}} onContextMenu={event=>openMenu(event)} ref={surface} style={{height:boardHeight,transform:`scale(${zoom})`,'--canvas-zoom':zoom} as CSSProperties}>
 <svg className="canvas-lines" width="2700" height={boardHeight} aria-label="Screen transitions"><defs><marker id={marker} viewBox="0 0 8 8" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" refX="7" refY="4" orient="auto"><path d="M1,1 L7,4 L1,7" fill="none" stroke="context-stroke" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/></marker></defs>{!versionPreview&&graph.edges.map(edge=>{
 const from=graph.screens.find(screen=>screen.id===edge.from);const to=graph.screens.find(screen=>screen.id===edge.to);if(!from||!to)return null;
 const parallel=graph.edges.filter(item=>item.from===edge.from&&item.to===edge.to||item.from===edge.to&&item.to===edge.from);const offset=parallel.indexOf(edge)*64;const forward=to.x>=from.x;const start=[from.x+(forward?258:-8),from.y+58+offset];const end=[to.x+(forward?-8:258),to.y+58+offset];const middle=(start[0]+end[0])/2;const status=result?.edges.find(item=>item.id===edge.id)?.status;
 const highlighted=highlightedEdgeId===edge.id;const box=edgeLabelBox({x:start[0],y:start[1]},{x:end[0],y:end[1]});
 return <g key={edge.id} role="img" aria-label={'Connection '+from.title+' to '+to.title} data-edge-id={edge.id} data-highlighted={highlighted?'true':undefined} className={(selectedEdges.has(edge.id)?'selected-transition':'unselected-transition')+(highlighted?' highlighted-transition':'')}><path d={`M${start[0]},${start[1]} C${middle},${start[1]} ${middle},${end[1]} ${end[0]},${end[1]}`} stroke={highlighted?'var(--inspector-highlight)':selectedEdges.has(edge.id)?color(status):'var(--border-strong)'} strokeWidth={highlighted?3:selectedEdges.has(edge.id)?1.25:1} fill="none" markerEnd={`url(#${marker})`} strokeDasharray={highlighted||selectedEdges.has(edge.id)?undefined:'6 5'}/><foreignObject x={box.x} y={box.y} width={box.width} height={box.height}><div className="transition-label"><span>{edge.responseCondition}</span>{selectedEdges.has(edge.id)&&<small>{status??'Visits '+route!.edgeIds.flatMap((id,index)=>id===edge.id?[index+1+' → '+(index+2)]:[]).join(', ')}</small>}{result&&!selectedEdges.has(edge.id)&&<small>Outside scenario</small>}</div></foreignObject></g>;
 })}</svg>
 {graph.screens.map(screen=>{if(versionPreview)return null;const outcome=result?.screens.find(item=>item.id===screen.id)?.status;const added=draftOverlay?.existing.find(item=>item.screenId===screen.id);const steps=screenNodeSteps(graph,route,screen.id);const editing=rename?.id===screen.id;return <article key={screen.id} data-screen-id={screen.id} className={'screen-node '+(added?'has-ai-draft-steps ':'')+(selectedScreens.has(screen.id)?'on-route ':'')+(selected===screen.id?'selected-screen':'')} style={{left:screen.x,top:screen.y,borderColor:selectedScreens.has(screen.id)?color(outcome):undefined}} aria-label={'Screen '+screen.title} tabIndex={onDelete||onInfo?0:undefined} onContextMenu={event=>openMenu(event,screen.id)} onKeyDown={event=>{
  const tag=(event.target as HTMLElement).tagName;
  if(tag!=='INPUT'&&tag!=='TEXTAREA'&&(event.key==='ContextMenu'||event.key==='F10'&&event.shiftKey)&&(onDelete||onInfo||onAppend||onRename)){event.preventDefault();openMenu(event,screen.id);return;}
  if(tag==='INPUT'||tag==='TEXTAREA'||event.target!==event.currentTarget||!renderInspector)return;
  if(event.key==='Enter'&&onSelect){event.preventDefault();focusInspector.current=screen.id;onSelect(screen.id);if(selected===screen.id)relayout(value=>value+1);}
  if(event.key==='Escape'&&inspected?.id===screen.id){event.preventDefault();closeInspector();}
 }}>
 {editing?<div className="screen-node-heading" onPointerDown={event=>startDrag(event,screen.id,screen.x,screen.y)} onPointerMove={event=>dragMove(event,screen.id)} onPointerUp={endDrag} onPointerCancel={endDrag}><span className="screen-icon">▣</span><input ref={titleInput} className="screen-node-title" aria-label={'Screen title for '+screen.title} maxLength={120} value={rename.draft} onPointerDown={event=>event.stopPropagation()} onChange={event=>setRename(current=>current&&current.id===screen.id?{...current,draft:event.target.value}:current)} onBlur={event=>{if(!closingRename.current)finishRename(true,event.currentTarget.value);}} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();event.stopPropagation();finishRename(true,event.currentTarget.value);}if(event.key==='Escape'){event.preventDefault();event.stopPropagation();finishRename(false);}}}/><span className="node-handle"/></div>:<button className="screen-node-heading" aria-label={'Select screen '+screen.title} onClick={()=>onSelect?.(screen.id)} onPointerDown={event=>startDrag(event,screen.id,screen.x,screen.y)} onPointerMove={event=>dragMove(event,screen.id)} onPointerUp={endDrag} onPointerCancel={endDrag} onKeyDown={event=>{const vectors:Record<string,[number,number]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};const direction=vectors[event.key];if(!direction||!onMove)return;event.preventDefault();const amount=event.shiftKey?40:10;onMove(screen.id,Math.max(0,Math.min(2400,screen.x+direction[0]*amount)),Math.max(0,Math.min(1400,screen.y+direction[1]*amount)));}}><span className="screen-icon">▣</span><span>{screen.title}</span><span className="node-handle"/></button>}
 {screen.referenceScreenshot?<div className="screen-reference-frame" onClick={()=>onSelect?.(screen.id)} onPointerDown={event=>startDrag(event,screen.id,screen.x,screen.y)} onPointerMove={event=>dragMove(event,screen.id)} onPointerUp={endDrag} onPointerCancel={endDrag}><img className="screen-reference" draggable={false} src={screen.referenceScreenshot} alt={'Reference for '+screen.title}/>{onRemoveCapture&&<button type="button" className="screen-reference-delete" aria-label={'Delete capture for '+screen.title} onPointerDown={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation();onRemoveCapture(screen.id);}}><DeleteIcon/></button>}</div>:null}
 {!!steps.length&&<ol className="screen-node-steps">{steps.map((step,index)=>{const boundary=index>0&&step.visit!==steps[index-1].visit;const className=[step.specified?'is-specified':'',boundary?'starts-visit':''].filter(Boolean).join(' ');return <li key={index} className={className||undefined}>{step.text}</li>;})}</ol>}
 {added&&<ol className="ai-draft-steps ai-draft-on-screen" data-testid="ai-draft-existing-steps">{added.steps.map((step,index)=><li key={index} data-testid="ai-draft-step" className={step.specified?'is-specified':undefined}>{step.text}</li>)}</ol>}
 {(outcome==='passed'||outcome==='failed')&&<p className={'node-outcome outcome '+outcome}>{outcome==='passed'?'✓':outcome==='failed'?'✕':'○'} {outcome}</p>}
 </article>;})}
 {draftOverlay&&!versionPreview&&<DraftOverlayLayer overlay={draftOverlay} zoom={zoom} onMove={onDraftMove}/>}
 {versionPreview&&<VersionPreviewLayer preview={versionPreview}/>}
 {!graph.screens.length&&!draftOverlay?.nodes.length&&!versionPreview&&<div className="canvas-empty"><h3>Build your screen map</h3><p>Add a screen and describe its checks. Screen titles are descriptive.</p></div>}
 </div></div></div>
 {contextMenu&&(contextMenu.screenId?onDelete||onInfo||onAppend||onRename:onAdd||onRun||onViewYaml||onUnusedConnections)&&<div ref={menu} className="canvas-context-menu" role="menu" aria-label={contextMenu.screenId?'Node menu':'Canvas menu'} style={{left:contextMenu.left,top:contextMenu.top}} onContextMenu={event=>event.preventDefault()} onKeyDown={event=>{
  if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  event.preventDefault();const items=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));const index=items.indexOf(document.activeElement as HTMLButtonElement);
  const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;items[next]?.focus();
 }}>
 {contextMenu.screenId&&onAppend&&<button role="menuitem" aria-label={'Add '+graph.screens.find(screen=>screen.id===contextMenu.screenId)?.title+' to scenario sequence'} onClick={()=>{setContextMenu(undefined);onAppend(contextMenu.screenId!);}}>Add to sequence</button>}
 {contextMenu.screenId&&onRename&&<button role="menuitem" onClick={()=>{const id=contextMenu.screenId!;setContextMenu(undefined);beginRename(id);}}>Rename</button>}
 {contextMenu.screenId&&onInfo&&<button role="menuitem" onClick={()=>{setContextMenu(undefined);onInfo(contextMenu.screenId!);}}>Node info</button>}
 {(contextMenu.screenId?onDelete:onAdd)&&<button role="menuitem" disabled={!contextMenu.screenId&&graph.screens.length>=40} onClick={()=>{setContextMenu(undefined);if(contextMenu.screenId)onDelete?.(contextMenu.screenId);else onAdd?.(contextMenu.x,contextMenu.y);}}>{contextMenu.screenId?'Delete node':'Add node'}</button>}
 {!contextMenu.screenId&&onRun&&<button role="menuitem" onClick={()=>{setContextMenu(undefined);onRun();}}>Run scenario</button>}
 {!contextMenu.screenId&&onViewYaml&&<button role="menuitem" disabled={viewYamlLocked||undefined} title={viewYamlLocked?runLockReason:undefined} onClick={()=>{const opener=contextTarget.current??surface.current;setContextMenu(undefined);onViewYaml(opener);}}>View YAML</button>}
 {!contextMenu.screenId&&onUnusedConnections&&<button role="menuitem" disabled={unusedLocked||undefined} title={unusedLocked?runLockReason:undefined} onClick={()=>{setContextMenu(undefined);if(!unusedLocked)onUnusedConnections();}}>Unused connections…</button>}
 </div>}
 {inspected&&!hideInspector&&<aside ref={card} className="floating-inspector" aria-hidden={inspectorYielded||undefined} aria-labelledby={marker+'-inspector-title'} data-inspector-side={placement?.side} data-inspector-clamped={placement?.clamped?'true':undefined} data-inspector-yielded={inspectorYielded?'true':undefined} data-slot-left={placement?.left} data-slot-top={placement?.top} style={placement?{left:inspectorYielded?-4000:placement.left,top:placement.top,maxHeight:placement.maxHeight,visibility:inspectorYielded?'hidden':undefined,pointerEvents:inspectorYielded?'none':undefined}:{visibility:'hidden'}} onKeyDown={event=>{if(event.defaultPrevented)return;if(event.key==='Tab'){moveInspectorTab(event,event.currentTarget);return;}if(event.key!=='Escape'||isEditableTarget(event.target)||document.querySelector('[data-script-editor]'))return;event.preventDefault();event.stopPropagation();closeInspector();}}>
 <header className="floating-inspector-header"><h3 id={marker+'-inspector-title'}>{inspected.title}</h3></header>
 {inspectorNote&&<p className="floating-inspector-note">{inspectorNote}</p>}
 <div className="floating-inspector-body">{renderInspector!(inspected.id)}</div>{overflow&&<div className="inspector-bottom-fade" aria-hidden="true"/>}
 <button type="button" className="floating-inspector-close" aria-label={'Close '+inspected.title+' inspector'} title="Close · Esc" onClick={closeInspector}>✕</button>
 </aside>}
 {result?.visits&&!renderInspector&&<section aria-label="Visit execution details"><h3>Visit execution details</h3>{result.visits.map((visit,index)=><details key={visit.id} open><summary onClick={()=>onInspect?.({kind:'visit',id:visit.id})}>Visit {index+1} · {graph.screens.find(screen=>screen.id===visit.screenId)?.title??visit.screenId} · {visit.status}</summary>{onInspect&&<button className="text-button" aria-label={'Inspect visit '+(index+1)} onClick={()=>onInspect({kind:'visit',id:visit.id})}>Inspect visit</button>}{result.occurrences?.filter(item=>item.visitId===visit.id).map(item=><p key={item.id}>{graph.screens.flatMap(screen=>screen.tests).find(test=>test.id===item.testId)?.label??item.testId} · {item.status}<small style={{display:'block'}}>{item.detail} {item.stepId}</small>{onInspect&&<button className="text-button" aria-label={'Inspect occurrence '+item.id} onClick={()=>onInspect({kind:'occurrence',id:item.id})}>Inspect action/check</button>}</p>)}</details>)}{result.transitions?.map((transition,index)=><p key={transition.id}>Transition {index+1} · {graph.edges.find(edge=>edge.id===transition.edgeId)?.responseCondition??transition.edgeId} · {transition.status}{onInspect&&<button className="text-button" aria-label={'Inspect transition '+(index+1)} onClick={()=>onInspect({kind:'transition',id:transition.id})}>Inspect connection occurrence</button>}</p>)}</section>}
 </div>;
}

export function CanvasEditor({graph,onChange,catalog,diagnostics,pathId,onPathChange,disabled,yaml,onYamlChange,onRun,onRepairSource,scenarioMode=false,scenarioId,scenarios=[],initialView,onViewChange,picker,cards,onCardPosition,yamlDeletionWarnings,onYamlDelete,run,draftInvalid=false,runScripts,reservedLines,scenarioPanel,onScenarioPanelChange,draftOverlay,draftReview,onDraftPlace,onDraftMove,versionPreview,hideInspector=false,sequenceTitle,knowledge}:{onRepairSource?:(ownerId:string)=>void;knowledge?:KnowledgeMount;scenarioId?:string;scenarios?:{id:string;name:string;pathId?:string}[];scenarioMode?:boolean;onRun?:()=>void;yaml?:string;onYamlChange?:(yaml:string)=>void;graph:CanvasGraph|undefined;onChange:(graph:CanvasGraph|undefined)=>void;catalog:CatalogEntry[];diagnostics:CanvasDiagnostic[];pathId:string;onPathChange:(id:string)=>void;disabled:boolean;initialView?:{zoom?:number;scrollLeft?:number;scrollTop?:number;selectedScreenId?:string;selectedVisitId?:string};onViewChange?:(view:{zoom:number;scrollLeft:number;scrollTop:number;selectedScreenId:string;selectedVisitId:string})=>void;picker?:PickerSession;cards?:{picker?:CardPosition;yaml?:CardPosition};onCardPosition?:(card:'picker'|'yaml',position:CardPosition)=>void;yamlDeletionWarnings?:(index:number)=>string[];onYamlDelete?:(yaml:string,index:number)=>()=>void;run?:InspectorRunFeed;draftInvalid?:boolean;runScripts?:RunScriptModel;reservedLines?:number[];scenarioPanel?:ReactNode;onScenarioPanelChange?:(open:boolean)=>void;draftOverlay?:DraftOverlay;draftReview?:ReactNode;onDraftPlace?:(positions:Record<string,{x:number;y:number}>)=>void;onDraftMove?:(key:string,x:number,y:number)=>void;versionPreview?:VersionCanvasPreview;hideInspector?:boolean;sequenceTitle?:string}){
 const [pending,setPending]=useState<{graph:CanvasGraph;source?:string;warnings:string[]}>();
 const [clearPending,setClearPending]=useState<{graph:CanvasGraph;source?:string;title:string;visits:string[]}>();
 const [linkedEdgeId,setLinkedEdgeId]=useState<string>();
 const [reviewNotice,setReviewNotice]=useState('');
 const [undo,setUndo]=useState<{graph:CanvasGraph;yaml?:string;after:CanvasGraph;afterYaml?:string;step?:{pathId:string;visitId:string;id:string;position:number;screenId:string}}>();
 const [unusedUndo,setUnusedUndo]=useState<{count:number;after:string;removed:{index:number;edge:CanvasGraph['edges'][number]}[]}>();
 const [newStep,setNewStep]=useState<{pathId:string;visitId:string;test:CanvasTest}>();
 const focusStep=useRef<{visitId:string;id?:string}|undefined>(undefined);
 useLayoutEffect(()=>{const target=focusStep.current;if(!target)return;focusStep.current=undefined;const visit=Array.from(document.querySelectorAll<HTMLElement>('.canvas-editor [data-visit-id]')).find(node=>node.dataset.visitId===target.visitId);const row=Array.from(visit?.querySelectorAll<HTMLElement>('[data-operation-id]')??[]).find(node=>node.dataset.operationId===target.id);(row?.querySelector<HTMLButtonElement>('.visit-step-summary')??visit?.querySelector<HTMLButtonElement>('.add-visit-step'))?.focus();});
 const dragging=useRef<{visitId:string;id:string}|undefined>(undefined);
 const [dropTarget,setDropTarget]=useState<{visitId:string;id:string;after:boolean}>();
 function endDrag(){dragging.current=undefined;setDropTarget(undefined);}
 const discardedVisit=useRef('');
 useEffect(()=>{if(newStep||!discardedVisit.current)return;const visitId=discardedVisit.current;discardedVisit.current='';Array.from(document.querySelectorAll<HTMLElement>('[data-visit-id]')).find(element=>element.dataset.visitId===visitId)?.querySelector<HTMLButtonElement>('.add-visit-step')?.focus();},[newStep]);
 const [expandedRow,setExpandedRow]=useState('');const [openScriptId,setOpenScriptId]=useState('');const [inspectorYielded,setInspectorYielded]=useState(false);const [panelOpen,setPanelOpen]=useState(false);const scriptOpener=useRef<HTMLElement|null>(null);const flowPrompt=useRef('');const restoreScriptFocus=useRef(false);const scenarioTrigger=useRef<HTMLButtonElement>(null);const scenarioPanelId=useId();const panelOpenRef=useRef(false);const notifyScenarioPanel=useRef(onScenarioPanelChange);panelOpenRef.current=panelOpen;notifyScenarioPanel.current=onScenarioPanelChange; const [scriptUndo,setScriptUndo]=useState<{text:string;rows:ScriptRow[];kind:'deleted'|'moved';rowId:string;index:number;at:number}|undefined>();const [announcement,setAnnouncement]=useState('');
 const [stepListFocus,setStepListFocus]=useState<{visitId:string;id:string}>();const [bindOpen,setBindOpen]=useState(false);
 useEffect(()=>{setScriptUndo(undefined);},[scenarioId]);
 const [nodeInfoId,setNodeInfoId]=useState('');const [yamlHost,setYamlHost]=useState(false);const [yamlOpen,setYamlOpen]=useState(false);const yamlOpener=useRef<HTMLElement|null>(null);
 const incomingGraph=graph;
 let displayGraph=graph;try{if(graph&&yaml)displayGraph=refreshChecks(graph,yaml);}catch{ /* Retain graph while invalid YAML is repaired. */ }
 graph=displayGraph;
 if(graph&&scenarioMode&&scenarioId)graph={...graph,paths:graph.paths.map(path=>({...path,scenarioId:scenarios.find(item=>item.pathId===path.id)?.id??path.scenarioId}))};
 const recovered=useContext(RecoveredFields);
 const restoredForms=(()=>{try{return recovered['canvas-authoring']?JSON.parse(recovered['canvas-authoring']) as Record<string,string>:{};}catch{return {};}})();
 const [selected,setSelectedState]=useState(()=>initialView?.selectedScreenId&&graph?.screens.some(screen=>screen.id===initialView.selectedScreenId)?initialView.selectedScreenId:'');const [selectedVisit,setSelectedVisit]=useState(()=>{const restored=graph?.paths.find(item=>item.id===pathId);return initialView?.selectedVisitId&&graph&&restored&&routeVisits(graph,restored).some((visit,index)=>visit.id===initialView.selectedVisitId&&visitScreenId(graph!,restored,index)===initialView.selectedScreenId)?initialView.selectedVisitId:'';});
 const panels=useSidePanels();
 function setSelected(id:string){setSelectedState(id);if(id)openPanel('nodeDetails');else closePanel('nodeDetails');}
  useEffect(()=>{if(selected&&(panels.open==='versions'||panels.open==='info'||panels.open==='settings'||panels.open==='results'||panels.open==='unused')){setSelectedState('');setSelectedVisit('');}},[selected,panels.open]);
 useEffect(()=>{if(selected&&panels.open!=='versions'&&panels.open!=='info'&&panels.open!=='settings')openPanel('nodeDetails');return()=>{closePanel('nodeDetails');};},[]);
 const [referenceIndex,setReferenceIndex]=useState('');const [testLabel,setTestLabel]=useState(restoredForms.testLabel??'');const [role,setRole]=useState<CanvasTest['role']>('test');
 const [repairTarget,setRepairTarget]=useState<{ownerId:string;visitId?:string}>();
 const [repairTest,setRepairTest]=useState('');const [from,setFrom]=useState(restoredForms.from??'');const [to,setTo]=useState(restoredForms.to??'');const [action,setAction]=useState(restoredForms.action??'');const [assertion,setAssertion]=useState(restoredForms.assertion??'');const [condition,setCondition]=useState(restoredForms.condition??'');const [pathName,setPathName]=useState(restoredForms.pathName??'');const [nextEdge,setNextEdge]=useState(restoredForms.nextEdge??'');const [error,setError]=useState('');
 const canvasDraft={testLabel,from,to,action,assertion,condition,pathName,nextEdge};
 // Report an incomplete editor so Save/Run/switch are blocked, without serializing the unsaved step.
 useWorkspaceDraft(!!newStep);
 useWorkspaceDraft(Object.values(canvasDraft).some(Boolean),'canvas-authoring',JSON.stringify(canvasDraft));
 const viewport=useRef({zoom:initialView?.zoom??.85,scrollLeft:initialView?.scrollLeft??0,scrollTop:initialView?.scrollTop??0});
 const sequenceBar=useRef<HTMLElement>(null);
 function claimInfo(){knowledge?.onDismissVersions?.();}
 const skipSelectedReport=useRef(true);
 useEffect(()=>{if(skipSelectedReport.current){skipSelectedReport.current=false;return;}onViewChange?.({...viewport.current,selectedScreenId:selected,selectedVisitId:selectedVisit});},[selected,selectedVisit]);
 const infoScreen=graph?.screens.find(screen=>screen.id===nodeInfoId);
 const screen=graph?.screens.find(screen=>screen.id===selected);const path=graph?.paths.find(path=>path.id===pathId);
 useLayoutEffect(()=>{
  const bar=sequenceBar.current;if(!bar?.closest('.workbench'))return;
  const place=()=>{
   const workspace=document.querySelector<HTMLElement>('.workbench .workspace-title');
   const device=document.querySelector<HTMLElement>('.workbench .device-toolbar');
   if(!workspace||!device)return;
   const gap=16;
   const left=workspace.getBoundingClientRect().right+gap;
   const rightEdge=device.getBoundingClientRect().left-gap;
   if(rightEdge-left<180){bar.style.top='88px';bar.style.left='300px';bar.style.right='16px';return;}
   bar.style.top='24px';bar.style.left=`${Math.round(left)}px`;bar.style.right=`${Math.round(window.innerWidth-rightEdge)}px`;
  };
  place();
  const observer=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(place);
  document.querySelectorAll('.workbench .workspace-title,.workbench .device-toolbar').forEach(node=>observer?.observe(node));
  window.addEventListener('resize',place);
  return()=>{observer?.disconnect();window.removeEventListener('resize',place);};
 },[scenarioMode,path?.id,scenarios.find(item=>item.id===scenarioId)?.name]);
 const runLocked=run?.status==='running';
 const runView=inspectorRunView(graph,pathId,run);
 const canvasResult=run?.canvas?.pathId===pathId?run.canvas:undefined;
 const entry=catalog[Number(referenceIndex)];
 const apiId=useId();
 const referenceDiagnostics=diagnostics.filter(item=>item.code!=='missing-destination');
 const liveDiagnostics=graph?diagnostics.filter(item=>item.code!=='missing-destination'||missingDestination(item.actionId!)):diagnostics;
 const seenPath=useRef(pathId);
 useEffect(()=>{if(seenPath.current===pathId)return;seenPath.current=pathId;setNewStep(undefined);setSelectedVisit('');setSelected('');setRepairTarget(undefined);setOpenScriptId('');},[pathId]);
 useEffect(()=>{
  if(!repairTarget)return;
  const operation=Array.from(document.querySelectorAll<HTMLElement>('.canvas-editor [data-operation-id]')).find(node=>node.dataset.operationId===repairTarget.ownerId);
  const node=Array.from(document.querySelectorAll<HTMLElement>('.canvas-editor [data-screen-id]')).find(node=>node.dataset.screenId===selected);
  const visit=Array.from(document.querySelectorAll<HTMLElement>('.canvas-editor [data-visit-id]')).find(node=>node.dataset.visitId===repairTarget.visitId);
  const target=operation??visit??node??document.querySelector<HTMLElement>('.canvas-editor');
  target?.scrollIntoView?.({block:'nearest'});
  (target?.querySelector<HTMLElement>('input[aria-label$=" selector"]')??target?.querySelector<HTMLElement>('.visit-step-repair button,button[aria-label$=" as scenario start"]')??target?.querySelector<HTMLElement>('button,select'))?.focus();
 },[repairTarget,selected]);
 function repairDiagnostic({ownerId,visitId}:{ownerId:string;visitId?:string}){
  const edge=graph?.edges.find(edge=>edge.id===ownerId);
  const node=graph?.screens.find(screen=>screen.id===ownerId||screen.tests.some(test=>test.id===ownerId||edge&&edgeActions(edge).includes(test.id)));
  const test=node?.tests.find(test=>test.id===ownerId)??node?.tests.find(test=>edge&&edgeActions(edge).includes(test.id));
  if(!node&&!graph?.paths.some(path=>path.id===ownerId)){onRepairSource?.(ownerId);return;}
  const index=path&&visitId?routeVisits(graph!,path).findIndex(visit=>visit.id===visitId):undefined;const visit=path&&index!==undefined&&index>=0?routeVisits(graph!,path)[index]:undefined;
  setSelectedVisit(visit?.id??'');setSelected(node?.id??(path&&index!==undefined?visitScreenId(graph!,path,index):undefined)??'');setExpandedRow(test?.id??'');setRepairTest(test&&!isAuthored(test)?test.id:'');setRepairTarget({ownerId:test?.id??ownerId,visitId:visit?.id});
 }
 const currentGraph=useRef(graph);currentGraph.current=graph;
 const undoMatches=!!undo&&(!undo.step||undo.step.pathId===pathId)&&yaml===undo.afterYaml&&JSON.stringify(graph)===JSON.stringify(undo.after);
 const undoAvailable=undoMatches&&!disabled&&!runLocked;
 useEffect(()=>{if(undo&&!undoMatches)setUndo(undefined);},[undo,undoMatches]);
 useEffect(()=>{if(!undo?.step)return;const timer=setTimeout(()=>setUndo(undefined),8000);return ()=>clearTimeout(timer);},[undo]);
 useEffect(()=>{if(unusedUndo&&JSON.stringify(incomingGraph)!==unusedUndo.after)setUnusedUndo(undefined);},[incomingGraph,unusedUndo]);
 useEffect(()=>{if(!unusedUndo)return;const timer=setTimeout(()=>setUnusedUndo(undefined),8000);return ()=>clearTimeout(timer);},[unusedUndo]);
 function undoChange(){
  if(!undo||!undoAvailable)return;
  if(undo.step){setSelected(undo.step.screenId);setSelectedVisit(undo.step.visitId);focusStep.current={visitId:undo.step.visitId,id:undo.step.id};}
  if(undo.yaml!==undefined)onYamlChange?.(undo.yaml);onChange(undo.graph);setUndo(undefined);
 }
 function removeUnused(){
  if(!incomingGraph||disabled||runLocked)return;
  const removed=unusedConnections(incomingGraph).map(edge=>({edge,index:incomingGraph.edges.indexOf(edge)})).filter(item=>item.index>=0);
  if(!removed.length)return;
  const next=removeUnusedConnections(incomingGraph);
  onChange(next);closePanel('unused');setUnusedUndo({count:removed.length,after:JSON.stringify(next),removed});
 }
 function undoUnusedRemoval(){
  if(!unusedUndo||!incomingGraph||disabled||runLocked||JSON.stringify(incomingGraph)!==unusedUndo.after)return;
  const edges=[...incomingGraph.edges];
  for(const item of [...unusedUndo.removed].sort((a,b)=>a.index-b.index))if(!edges.some(edge=>edge.id===item.edge.id))edges.splice(Math.min(item.index,edges.length),0,item.edge);
  onChange({...incomingGraph,edges});setUnusedUndo(undefined);
 }
 const referenceVersion=catalog.map(entry=>entry.fingerprint).join(',');
 useEffect(()=>{setReferenceIndex('');},[referenceVersion]);
 function perform(update:()=>void){try{update();setError('');}catch(error){setError(error instanceof Error?error.message:'Canvas change failed.');}}
 function changeChecks(next:CanvasGraph,deletion=false,step?:NonNullable<typeof undo>['step']){
  if(!graph||yaml===undefined||!onYamlChange)throw new Error('Open executable YAML before authoring checks.');
  if(next.screens.some(screen=>screen.tests.length>600)||next.edges.some(edge=>edgeActions(edge).length>600))throw new Error('This node has reached its stored step limit. Remove unused steps before adding more.');
  const nextYaml=writeChecks(yaml,graph,next);next=refreshChecks(next,nextYaml);
  if(deletion)setUndo({graph,yaml,after:next,afterYaml:nextYaml,step});
  onYamlChange(nextYaml);onChange(next);return {graph:next,yaml:nextYaml};
 }
 function editOperation(testId:string,visitId:string|undefined,edit:(canvas:CanvasGraph,id:string)=>CanvasGraph,undoChange=false){
  perform(()=>{const privateOperation=visitId?privateVisitOperation(graph!,pathId,visitId,testId):{graph:graph!,testId};if(privateOperation.graph.screens.some(screen=>screen.tests.length>600))throw new Error('This node has reached its stored step limit. Remove unused steps before copying more.');changeChecks(edit(privateOperation.graph,privateOperation.testId),undoChange);});
 }
 function updateOperation(testId:string,visitId:string|undefined,edit:(test:CanvasTest)=>CanvasTest){editOperation(testId,visitId,(canvas,id)=>({...canvas,screens:canvas.screens.map(screen=>({...screen,tests:screen.tests.map(test=>test.id===id?edit(test):test)}))}));}
 function withElementSelector(test:CanvasTest,selector:ElementSelector):CanvasTest{
  if(test.check)return {...test,check:{...test.check,target:selector.target,match:selector.match,value:selector.value}};
  if(test.tap)return {...test,tap:{...test.tap,target:selector.target,match:selector.match,value:selector.value}};
  if(test.back)return {...test,back:true,backSelector:{...(backControl(test)??{target:'text',match:'exact',value:''}),target:selector.target,match:selector.match,value:selector.value}};
  return test;
 }
 function bindSelectors(updates:BindUpdate[]){
  if(runLocked||!updates.length||!graph||!path)return;
  perform(()=>{
   let next=graph;
   for(const update of updates){
    const owned=privateVisitOperation(next,pathId,update.visitId,update.testId);
    next={...owned.graph,screens:owned.graph.screens.map(screen=>({...screen,tests:screen.tests.map(test=>test.id===owned.testId?withElementSelector(test,update.selector):test)}))};
   }
   changeChecks(next,true);
  });
 }
 // This legacy path edits screen/connection operations only; visits commit their local drafts through saveVisitStep.
 function updateCheck(screenId:string,id:string,patch:Partial<ScreenCheck>,visitId?:string){updateOperation(id,visitId,test=>test.back?{...test,backSelector:{...backControl(test)!,...patch}}:test.tap?{...test,tap:{...test.tap,...patch}}:{...test,check:{...test.check!,...patch}});}
 function moveOperation(screenId:string,id:string,neighbor:string,visitId?:string){
  perform(()=>{if(visitId&&path){const next=freezeVisitOperations(graph!);const index=routeVisits(next,path).findIndex(visit=>visit.id===visitId);const ids=[...visitOperations(next,next.paths.find(item=>item.id===pathId)!,index)];const at=ids.indexOf(id);const other=ids.indexOf(neighbor);[ids[at],ids[other]]=[ids[other],ids[at]];changeChecks(updateVisitOperations(next,pathId,visitId,ids),true);focusStep.current={visitId,id};setAnnouncement('Step '+(at+1)+' moved to position '+(other+1)+'.');}
  else{const node=graph!.screens.find(screen=>screen.id===screenId)!;const tests=[...node.tests];const at=tests.findIndex(item=>item.id===id);const other=tests.findIndex(item=>item.id===neighbor);[tests[at],tests[other]]=[tests[other],tests[at]];changeChecks({...graph!,screens:graph!.screens.map(screen=>screen.id===screenId?{...screen,tests}:screen)});}});
 }
 function addCheck(screenId:string,visitIndex?:number){
  let next=freezeVisitOperations(graph!);const test={...draftScreenCheck(),scenarioIds:scenarioMode&&scenarioId?[scenarioId]:undefined};
  next={...next,screens:next.screens.map(screen=>screen.id===screenId?{...screen,tests:[...screen.tests,test]}:screen)};
  if(visitIndex!==undefined&&path){const visit=routeVisits(graph!,path)[visitIndex];const current=next.paths.find(item=>item.id===pathId)!;const ids=[...visitOperations(next,current,visitIndex)];const at=ids.findIndex(id=>!next.screens.find(screen=>screen.id===screenId)!.tests.find(test=>test.id===id)?.check);ids.splice(at<0?ids.length:at,0,test.id);next=updateVisitOperations(next,pathId,visit.id,ids);setSelected(screenId);setSelectedVisit(visit.id);}
  else for(const item of next.paths)if(!item.scenarioId&&item.screenId===screenId&&!item.edgeIds.length&&item.visits?.[0]?.operationIds)next=updateVisitOperations(next,item.id,item.visits[0].id,[...item.visits[0].operationIds,test.id]);
  changeChecks(next);setExpandedRow(test.id);
 }
 function requestDeletion(deletion:CanvasDeletion){
  const plan=planCanvasDeletion(graph!,deletion);setPending({...plan,source:yaml});
 }
 function commitRemoval(next:CanvasGraph,step?:NonNullable<typeof undo>['step']){
  if(yaml!==undefined&&onYamlChange)changeChecks(next,true,step);else{setUndo({graph:graph!,after:next,step});onChange(next);}
 }
 function deleteOperation(test:CanvasTest,visitId?:string){
  perform(()=>{
   const current=path&&visitId?routeVisits(graph!,path).findIndex(visit=>visit.id===visitId):-1;
   const ids=current>=0?visitOperations(graph!,path!,current):[];const position=ids.indexOf(test.id);
   const screenId=graph!.screens.find(screen=>screen.tests.some(item=>item.id===test.id))!.id;
   const onScreen=(id:string)=>graph!.screens.find(screen=>screen.id===screenId)!.tests.some(item=>item.id===id);
   const surviving=ids.filter(id=>id!==test.id);
   // DOM focus: next editable on this screen after the deleted row (skip repair ids); undefined → Add step.
   const nextFocus=ids.slice(position+1).find(id=>surviving.includes(id)&&onScreen(id));
   // List tab stop: prefer that row, else any surviving on-screen row so the composite stop remains.
   const listFocus=nextFocus??surviving.find(onScreen)??surviving.at(-1);
   commitRemoval(planCanvasDeletion(graph!,{kind:'operation',id:test.id,...(visitId?{pathId,visitId}: {})}).graph,visitId?{pathId,visitId,id:test.id,position:position+1,screenId}:undefined);
   if(visitId){
    focusStep.current={visitId,id:nextFocus};
    setStepListFocus(listFocus?{visitId,id:listFocus}:undefined);
   }
   setExpandedRow('');
  });
 }
 // Legacy start-only routes run an unconnected action only when their first visit lists it.
 function startOnlyPaths(testId:string){return graph?.paths.filter(item=>!item.scenarioId&&item.screenId&&!item.edgeIds.length&&graph!.screens.find(screen=>screen.id===item.screenId)?.tests.some(test=>test.id===testId))??[];}
 function missingDestination(testId:string){return !graph!.edges.some(edge=>edgeActions(edge).includes(testId))&&startOnlyPaths(testId).some(item=>!routeVisits(graph!,item)[0]?.operationIds?.includes(testId));}
 function staysOnScreen(testId:string){return !graph!.edges.some(edge=>edgeActions(edge).includes(testId))&&startOnlyPaths(testId).length>0&&!missingDestination(testId);}
 function destinationWarning(test:CanvasTest){return !test.check&&liveDiagnostics.some(item=>item.code==='missing-destination'&&item.actionId===test.id);}
 function openDestination(button:HTMLElement,testId:string){
  setExpandedRow(testId);
  const row=button.closest<HTMLElement>('.canvas-operation');const details=row?.querySelector('details');if(details)details.open=true;
  const select=row?.querySelector<HTMLSelectElement>('select[aria-label$=" destination"]');select?.focus();
  try{select?.showPicker?.();}catch{ /* Focus remains on the destination when the picker cannot open. */ }
 }
 function stayOnScreen(test:CanvasTest){
  let next=graph!;
  for(const item of startOnlyPaths(test.id)){const visit=routeVisits(next,item)[0];const ids=visitOperations(next,item,0);if(ids.includes(test.id))continue;
   const operationIds=visit.operationIds?[...ids,test.id]:next.screens.find(screen=>screen.id===item.screenId)!.tests.filter(candidate=>candidate.id===test.id||ids.includes(candidate.id)).map(candidate=>candidate.id);
   next=updateVisitOperations(next,item.id,visit.id,operationIds);}
  onChange(next);
 }
 // A frozen first visit must list the navigating action. Later visits keep deriving their destination checks.
 function continueFrozenStart(before:CanvasGraph,after:CanvasGraph,actionId:string):CanvasGraph{
  return {...after,paths:after.paths.map(item=>{const prior=before.paths.find(candidate=>candidate.id===item.id);
   if(!prior||prior.scenarioId||prior.edgeIds.length||!item.edgeIds.length||routeVisits(before,prior)[0]?.operationIds===undefined)return item;
   return {...item,visits:routeVisits(after,item).map((visit,index)=>{if(index===0)return {...visit,operationIds:[...visit.operationIds!.filter(id=>id!==actionId),actionId]};const {operationIds:_derived,...rest}=visit;return rest;})};
  })};
 }
 function announceDestination(before:CanvasGraph,next:CanvasGraph,screenId:string,testId:string,visitId:string|undefined,to:string,previous:string){
  const fromTitle=next.screens.find(screen=>screen.id===screenId)?.title??'Missing screen';
  const toTitle=next.screens.find(screen=>screen.id===to)?.title??'Missing screen';
  const route=next.paths.find(item=>item.id===pathId);
  const visitIndex=route&&visitId?routeVisits(next,route).findIndex(visit=>visit.id===visitId):-1;
  const ids=route&&visitIndex>=0?visitOperations(next,route,visitIndex):[];
  const actionNumber=ids.filter(id=>{const item=next.screens.find(screen=>screen.id===screenId)?.tests.find(test=>test.id===id);return item&&!item.check;}).indexOf(testId)+1;
  const destinationVisit=visitIndex>=0?visitIndex+2:route?route.edgeIds.length+1:2;
  setAnnouncement('Linked '+fromTitle+' action '+(actionNumber||1)+' to '+toTitle+' (Visit '+destinationVisit+')');
  const edge=next.edges.find(item=>item.from===screenId&&edgeActions(item).includes(testId));
  if(edge)setLinkedEdgeId(edge.id);
  if(previous&&previous!==to&&route&&visitIndex>=0){
   const reviews:string[]=[];
   for(let index=visitIndex+1;index<routeVisits(next,route).length;index++){
    const id=visitScreenId(next,route,index);
    const operations=visitOperations(next,route,index);
    if(operations.some(operationId=>!next.screens.find(screen=>screen.id===id)?.tests.some(test=>test.id===operationId)))reviews.push('Visit '+(index+1));
   }
   setReviewNotice(reviews.length?'Review '+reviews.join(', '):'');
  }else setReviewNotice('');
 }
 function destinationChange(screenId:string,test:CanvasTest,visitId:string|undefined,to:string){
  const current=graph!.edges.find(item=>item.from===screenId&&edgeActions(item).includes(test.id))?.to??'';
  if(!to&&missingDestination(test.id)){stayOnScreen(test);return;}
  if(to===current)return;
  if(!to){
   const edge=graph!.edges.find(item=>item.from===screenId&&edgeActions(item).includes(test.id));
   if(!edge)return;
   const privateOperation=visitId?privateVisitOperation(graph!,pathId,visitId,test.id):{graph:graph!,testId:test.id};
   const plan=planCanvasDeletion(privateOperation.graph,{kind:'operation',id:privateOperation.testId,clearDestination:true,...(visitId?{pathId,visitId}: {})});
   const title=graph!.screens.find(screen=>screen.id===edge.to)?.title??'Missing screen';
   const beforeCount=path?routeVisits(graph!,path).length:0;
   const afterPath=plan.graph.paths.find(item=>item.id===pathId);
   const afterCount=afterPath?routeVisits(plan.graph,afterPath).length:0;
   const visits=beforeCount>afterCount?Array.from({length:beforeCount-afterCount},(_,index)=>'Visit '+(afterCount+index+1)):plan.warnings;
   setClearPending({graph:plan.graph,source:yaml,title,visits});
   return;
  }
  perform(()=>{
   const privateOperation=visitId?privateVisitOperation(graph!,pathId,visitId,test.id):{graph:graph!,testId:test.id};
   const previous=privateOperation.graph.edges.find(item=>item.from===screenId&&edgeActions(item).includes(privateOperation.testId))?.to??'';
   const next=visitId?connectVisitAction(privateOperation.graph,pathId,visitId,privateOperation.testId,to):continueFrozenStart(privateOperation.graph,connectCanvasAction(privateOperation.graph,screenId,privateOperation.testId,to,pathId).graph,privateOperation.testId);
   if(yaml!==undefined&&onYamlChange)changeChecks(next);else onChange(next);
   announceDestination(graph!,next,screenId,privateOperation.testId,visitId,to,previous);
  });
 }
 function createDestination(screenId:string,test:CanvasTest,visitId:string|undefined,title:string){
  perform(()=>{
   if(!title.trim())throw new Error('Name the screen.');
   if(graph!.screens.length>=40)throw new Error('This canvas supports up to 40 screens.');
   const id=identity();const source=graph!.screens.find(screen=>screen.id===screenId)!;
   let next:CanvasGraph={...graph!,screens:[...graph!.screens,{id,title:title.trim(),x:source.x+370,y:source.y,tests:[]}]};
   const privateOperation=visitId?privateVisitOperation(next,pathId,visitId,test.id):{graph:next,testId:test.id};
   next=visitId?connectVisitAction(privateOperation.graph,pathId,visitId,privateOperation.testId,id):continueFrozenStart(privateOperation.graph,connectCanvasAction(privateOperation.graph,screenId,privateOperation.testId,id,pathId).graph,privateOperation.testId);
   if(yaml!==undefined&&onYamlChange)changeChecks(next);else onChange(next);
   announceDestination(graph!,next,screenId,privateOperation.testId,visitId,id,'');
   setSelected(screenId);if(visitId)setSelectedVisit(visitId);
  });
 }
 function assignedScenarios(test:CanvasTest){
  if(test.scenarioIds!==undefined)return test.scenarioIds;
  if(test.check)return scenarios.map(item=>item.id);
  const edges=graph!.edges.filter(edge=>edgeActions(edge).includes(test.id));
  return scenarios.filter(item=>graph!.paths.find(path=>path.id===item.pathId)?.edgeIds.some(id=>edges.some(edge=>edge.id===id))).map(item=>item.id);
 }
 function visibleOperation(test:CanvasTest){return !scenarioMode||!scenarioId||assignedScenarios(test).includes(scenarioId);}
 function assignOperation(test:CanvasTest,id:string,include:boolean){
  const ids=assignedScenarios(test);const scenarioIds=include?[...new Set([...ids,id])]:ids.filter(item=>item!==id);
  const owner=scenarios.find(item=>item.id===id);
  const connections=graph!.edges.filter(edge=>edgeActions(edge).includes(test.id));
  let next={...graph!,screens:graph!.screens.map(screen=>({...screen,tests:screen.tests.map(item=>item.id===test.id?{...item,scenarioIds}:item)}))};
  if(include&&!test.check&&connections.length===1){const edge=connections[0];next={...next,paths:next.paths.map(path=>{const tail=visitScreenId(next,path,path.edgeIds.length);return path.id===owner?.pathId&&tail===edge.from&&!path.finished&&!path.edgeIds.includes(edge.id)?{...path,...appendRouteTransition(next,path,edge.id)}:path;})};}
  onChange(next);if(include&&id===scenarioId)setExpandedRow(test.id);
 }
 function setScenarioStart(screenId:string){
  if(!graph||!path||!scenarioId)return;
  const canvas=graph;
  let next:CanvasGraph['paths'][number]={...path,screenId,finished:false,edgeIds:[] as string[],visits:[{id:identity()}]};
  let tail=screenId;
  // Follow only an unambiguous continuation made from this scenario's shared actions.
  while(next.edgeIds.length<80){
   const connections=graph.edges.filter(edge=>edge.from===tail&&edgeActions(edge).some(id=>canvas.screens.find(screen=>screen.id===tail)?.tests.some(test=>test.id===id&&assignedScenarios(test).includes(scenarioId))));
   if(connections.length!==1||next.edgeIds.includes(connections[0].id))break;
   next={...next,...appendRouteTransition(graph,next,connections[0].id)};
   tail=connections[0].to;
  }
  const base=freezeVisitOperations(graph);onChange(freezeVisitOperations({...base,paths:base.paths.map(item=>item.id===pathId?next:item)}));
 }
 function appendConnection(edgeId:string){
  if(!graph||!path||!scenarioId)throw new Error('Select a scenario and choose its start first.');
  if(path.finished)throw new Error('Resume this sequence before adding a visit.');
  const edge=graph.edges.find(edge=>edge.id===edgeId);
  const tail=visitScreenId(graph,path,path.edgeIds.length);
  if(!edge||edge.from!==tail)throw new Error('Choose a connection from the current end '+(graph.screens.find(screen=>screen.id===tail)?.title??'screen')+'.');
  let next=freezeVisitOperations(graph);
  const current=next.paths.find(item=>item.id===pathId)!;const index=current.edgeIds.length;const visit=routeVisits(next,current)[index];
  const ids=connectionVisitActions(next,current,edge);next=updateVisitOperations(next,pathId,visit.id,[...new Set([...visitOperations(next,current,index),...ids])]);
  next={...next,screens:next.screens.map(screen=>({...screen,tests:screen.tests.map(test=>ids.includes(test.id)?{...test,scenarioIds:[...new Set([...assignedScenarios(test),scenarioId])]}:test)})),paths:next.paths.map(item=>item.id===pathId?appendRouteTransition(next,item,edgeId):item)};
  onChange(next);

  setSelected(edge.to);setSelectedVisit(routeVisits(next,next.paths.find(item=>item.id===pathId)!).at(-1)!.id);
 }
 function appendScreen(screenId:string){
  if(!graph||!path?.screenId)throw new Error('Choose this scenario’s start first.');
  const tail=visitScreenId(graph,path,path.edgeIds.length);
  const edges=graph.edges.filter(edge=>edge.from===tail&&edge.to===screenId);
  if(!edges.length)throw new Error('No connection from '+graph.screens.find(screen=>screen.id===tail)?.title+' to '+graph.screens.find(screen=>screen.id===screenId)?.title+'. Draw a connection first.');
  if(edges.length>1)throw new Error('Several connections reach this node. Choose the named connection at the current end.');
  appendConnection(edges[0].id);
 }
 function membershipControl(test:CanvasTest){return <details className="operation-scenarios"><summary>Scenarios</summary>{scenarios.map(item=><label className="checkbox-label" key={item.id}><input type="checkbox" aria-label={'Use '+canvasTestLabel(test)+' in '+item.name} checked={assignedScenarios(test).includes(item.id)} onChange={event=>perform(()=>assignOperation(test,item.id,event.target.checked))}/>{item.name}</label>)}</details>;}
 function addVisitStep(visitId:string,command:string){
  if(command==='runScript'){
    if(!runScripts||!graph)return;
    const current=graph.paths.find(item=>item.id===pathId);if(!current)return;
    const visitIndex=routeVisits(graph,current).findIndex(visit=>visit.id===visitId);
    const opener=document.activeElement;if(opener instanceof HTMLElement)scriptOpener.current=opener;setScriptUndo(undefined);setOpenScriptId(runScripts.onAdd(anchorForNewScript(orderedScenarioSteps(graph,current.id),visitIndex<0?current.edgeIds.length:visitIndex)));
    return;
  }
  const test:CanvasTest={...draftNavigationAction(),scenarioIds:scenarioId?[scenarioId]:undefined};
  if(command==='inputText'){test.tap=undefined;test.input='';}
  if(command==='back'){test.tap=undefined;test.back=true;test.backSelector={target:'text',match:'exact',value:'Back'};}
  if(command.startsWith('assert')){test.tap=undefined;test.role='assertion';test.label='Screen check';test.check={target:'text',match:'exact',value:'',visibility:command==='assertVisible'?'visible':'absent'};}
  // Validate limits now, but keep the new step out of graph/source until its first valid commit.
  appendVisitStep(graph!,pathId,visitId,test);setNewStep({pathId,visitId,test});setExpandedRow(test.id);setStepListFocus({visitId,id:test.id});
 }
 function discardVisitStep(visitId:string){
  discardedVisit.current=visitId;setNewStep(undefined);setExpandedRow('');
  const current=path?routeVisits(graph!,path).findIndex(visit=>visit.id===visitId):-1;
  const ids=current>=0?visitOperations(graph!,path!,current):[];
  const fallback=ids.at(-1);
  setStepListFocus(fallback?{visitId,id:fallback}:undefined);
 }
 function saveVisitStep(screenId:string,visitId:string,test:CanvasTest,to:string,connectionName?:string,newScreenTitle?:string){
  if(newStep?.test.id===test.id){
   const selector=test.check??test.tap??backControl(test);if(selector&&!isCommittableSelector(selector.value))return;
   perform(()=>{
    let next=appendVisitStep(graph!,pathId,visitId,test);
    if(newScreenTitle!==undefined){
     if(!newScreenTitle.trim())throw new Error('Name the screen.');
     if(next.screens.length>=40)throw new Error('This canvas supports up to 40 screens.');
     const id=identity();const source=next.screens.find(screen=>screen.id===screenId)!;
     next={...next,screens:[...next.screens,{id,title:newScreenTitle.trim(),x:source.x+370,y:source.y,tests:[]}]};
     next=connectVisitAction(next,pathId,visitId,test.id,id);
     changeChecks(next,true);announceDestination(graph!,next,screenId,test.id,visitId,id,'');
    }else if(to){next=connectVisitAction(next,pathId,visitId,test.id,to);changeChecks(next,true);announceDestination(graph!,next,screenId,test.id,visitId,to,'');}
    else changeChecks(next,true);
    setNewStep(undefined);
   });
   return;
  }
  const current=graph!.screens.find(screen=>screen.id===screenId)!.tests.find(item=>item.id===test.id)!;
  const connection=graph!.edges.find(edge=>edge.from===screenId&&edgeActions(edge).includes(test.id));
  const unchanged=(['tap','check','input','back','backSelector'] as const).every(key=>JSON.stringify(current[key])===JSON.stringify(test[key]))&&connectionName===connection?.responseCondition;
  if(unchanged)return;
  editOperation(test.id,visitId,(canvas,id)=>{
   let next={...canvas,screens:canvas.screens.map(screen=>({...screen,tests:screen.tests.map(item=>item.id===id?{...test,id,reference:item.reference}:item)}))};
   if(connection&&connectionName!==undefined)next={...next,edges:next.edges.map(edge=>edge.id===connection.id?{...edge,responseCondition:connectionName}:edge)};
   return next;
  });
 }
 function orderedSteps(){return graph&&path?orderedScenarioSteps(graph,path.id):[];}
 function renderScript(row:ScriptRecord){
  if(!runScripts)return null;
  const ordered=orderedSteps();
  const view={...scriptRowView(row,runScripts.rows,ordered,runScripts.trust,runScripts.results,runScripts.running,runScripts.passedRun,runScripts.executionOrder),trustUnknown:!!runScripts.trustLoadFailed};
  const group=runScripts.rows.filter(item=>item.beforeStep.index===row.beforeStep.index);
  const position=group.findIndex(item=>item.id===row.id);
  const canMoveUp=position>0||row.beforeStep.index>0;
  const canMoveDown=position<group.length-1||row.beforeStep.index<ordered.length;
  const afterLast=row.beforeStep.index>=ordered.length;
  const snapshot=():ScriptRow[]=>runScripts.rows.map(({id,label,source,beforeStep})=>({id,label,source,beforeStep}));
  return <Fragment key={row.id}><ScriptStepRow row={row} view={view} reveal={runScripts.revealBlocks} open={openScriptId===row.id} runLocked={runLocked} stepNumber={afterLast?ordered.length:row.beforeStep.index+1} afterLast={afterLast} canMoveUp={canMoveUp} canMoveDown={canMoveDown} onOpen={()=>{const opener=document.activeElement;if(opener instanceof HTMLElement)scriptOpener.current=opener;setOpenScriptId(row.id);}} onMove={direction=>{const rows=snapshot();runScripts.onMove(row.id,direction,ordered.length,index=>index>=ordered.length?endAnchorFingerprint(ordered.at(-1)?.fingerprint):ordered[index]?.fingerprint??'');setScriptUndo({text:'Run script moved',rows,kind:'moved',rowId:row.id,index:row.beforeStep.index,at:position});}} onDelete={()=>{const rows=snapshot();const at=runScripts.rows.filter(item=>item.beforeStep.index===row.beforeStep.index).findIndex(item=>item.id===row.id);runScripts.onDelete(row.id);setScriptUndo({text:'Run script deleted',rows,kind:'deleted',rowId:row.id,index:row.beforeStep.index,at:Math.max(0,at)});if(openScriptId===row.id)setOpenScriptId('');}}/>{scriptUndo?.kind==='moved'&&scriptUndo.rowId===row.id&&scriptUndoLine()}</Fragment>;
 }
 function scriptUndoLine(){
  if(!scriptUndo||!runScripts)return null;
  return <p className="script-undo" role="status">{scriptUndo.text} · <button type="button" onClick={()=>{runScripts.onReplace(scriptUndo.rows);setScriptUndo(undefined);}}>↶ Undo</button></p>;
 }
 function anchorVisit(index:number){
  const ordered=orderedSteps();
  if(!graph||!path)return '';
  if(index>=ordered.length)return routeVisits(graph,path).at(-1)?.id??'';
  return ordered[index]?.visitId??'';
 }
 function renderAnchored(rows:ScriptRecord[],anchorIndex:number|undefined,visitId:string){
  const showDeleted=anchorIndex!==undefined&&scriptUndo?.kind==='deleted'&&scriptUndo.index===anchorIndex&&anchorVisit(anchorIndex)===visitId;
  const nodes:ReactNode[]=[];
  let placed=false;
  rows.forEach((row,position)=>{
    if(showDeleted&&scriptUndo?.at===position){nodes.push(<Fragment key={'undo-'+anchorIndex+'-'+position}>{scriptUndoLine()}</Fragment>);placed=true;}
    nodes.push(renderScript(row));
  });
  if(showDeleted&&!placed)nodes.push(<Fragment key={'undo-'+anchorIndex}>{scriptUndoLine()}</Fragment>);
  return nodes;
 }
 function scriptsBefore(testId:string,visitId:string){
  if(!runScripts)return [];
  const step=orderedSteps().find(item=>item.id===testId&&item.visitId===visitId);
  if(!step)return [];
  return runScripts.rows.filter(row=>row.beforeStep.index===step.globalIndex);
 }
 function pendingScripts(visitId:string){
  if(!runScripts||!graph||!path)return [];
  const ordered=orderedSteps();
  const visits=routeVisits(graph,path);
  const visitIndex=visits.findIndex(visit=>visit.id===visitId);
  if(visitIndex<0)return [];
  const end=ordered.filter(step=>step.visitIndex<=visitIndex).length;
  const last=visitIndex===visits.length-1;
  return runScripts.rows.filter(row=>row.beforeStep.index>=ordered.length&&(last?row.beforeStep.index>=end:row.beforeStep.index===end));
 }
 function offersScript(visitId:string){
  if(!graph||!path)return true;
  const visitIndex=routeVisits(graph,path).findIndex(visit=>visit.id===visitId);
  if(visitIndex<0)return true;
  const ordered=orderedSteps();
  if(anchorTargetsDraft(anchorForNewScript(ordered,visitIndex),ordered))return false;
  const screen=graph.screens.find(item=>item.id===visitScreenId(graph,path,visitIndex));
  const system=visitOperations(graph,path,visitIndex).some(id=>{const test=screen?.tests.find(item=>item.id===id);return !!test&&(test.role==='setup'||test.role==='handler'||test.reference.kind==='setup'||test.reference.kind==='handler');});
  return !(system&&!ordered.some(step=>step.visitId===visitId));
 }
 function scriptById(id:string){return runScripts?.rows.find(item=>item.id===id)??runScripts?.flowRows?.find(item=>item.id===id);}
 function renderFlowScripts(visitId:string){
  if(!runScripts?.flowRows?.length||!graph||!path)return null;
  const visits=routeVisits(graph,path);
  if(visits.findIndex(visit=>visit.id===visitId)!==visits.length-1)return null;
  return runScripts.flowRows.map(row=>{
   const view={...scriptRowView(row,[row],orderedSteps(),runScripts.trust,runScripts.results,runScripts.running,runScripts.passedRun,runScripts.executionOrder),trustUnknown:!!runScripts.trustLoadFailed};
   return <ScriptStepRow key={row.id} row={row} view={view} reveal={runScripts.revealBlocks} open={openScriptId===row.id} runLocked={runLocked} stepNumber={orderedSteps().length} quiet canMoveUp={false} canMoveDown={false} onOpen={()=>{const opener=document.activeElement;if(opener instanceof HTMLElement)scriptOpener.current=opener;setOpenScriptId(row.id);}} onMove={()=>{}} onDelete={()=>{}}/>;
  });
 }
 function closeScript(){
  const row=scriptById(openScriptId);
  if(row&&!row.flow&&!row.source.trim())runScripts?.onDelete(row.id);
  restoreScriptFocus.current=true;setInspectorYielded(false);setOpenScriptId('');
 }
 function closeScenarioPanel(){
  setPanelOpen(false);
  notifyScenarioPanel.current?.(false);
  scenarioTrigger.current?.focus();
 }
 function openScenarioPanel(){
  if(openScriptId){closeScript();restoreScriptFocus.current=false;}
  setPanelOpen(true);
  notifyScenarioPanel.current?.(true);
 }
 useEffect(()=>()=>{if(panelOpenRef.current)notifyScenarioPanel.current?.(false);},[]);
 useEffect(()=>{
  if(openScriptId||!restoreScriptFocus.current)return;
  restoreScriptFocus.current=false;
  const opener=scriptOpener.current;scriptOpener.current=null;
  const target=opener?.isConnected?opener:document.querySelector<HTMLElement>('.floating-inspector .visit-section-heading');
  target?.focus();
 },[openScriptId]);
 useEffect(()=>{
  const first=runScripts?.flowRows?.[0];
  if(!first||runScripts?.trustLoadFailed||flowPrompt.current===first.id)return;
  flowPrompt.current=first.id;
  setOpenScriptId(current=>scriptById(current)?current:first.id);
 },[runScripts?.flowRows,runScripts?.trustLoadFailed]);
 function stepRunStatus(visitId:string,testId:string){
  const base=runView?.stepStatus(visitId,testId);
  if(!runScripts)return base;
  const step=orderedSteps().find(item=>item.id===testId&&item.visitId===visitId);
  if(step&&stepNotRun(step,runScripts.rows,runScripts.results,runScripts.executionOrder))return {tone:'not-run' as const};
  return base;
 }
 function renderChecks(screenId:string,edgeId?:string,visitIndex?:number){const node=graph!.screens.find(screen=>screen.id===screenId);if(!node)return <p>Restore the missing source screen before editing its actions.</p>;const visit=visitIndex!==undefined&&path?routeVisits(graph!,path)[visitIndex]:undefined;const visitIds=visitIndex!==undefined&&path?visitOperations(graph!,path,visitIndex):undefined;const edge=graph!.edges.find(edge=>edge.id===edgeId);const operations=visitIds?visitIds.flatMap(id=>node.tests.filter(test=>test.id===id)):(scenarioMode?node.tests.filter(isAuthored):edge?edgeActions(edge).flatMap(id=>node.tests.filter(test=>test.id===id)):node.tests.filter(test=>isAuthored(test)&&!graph!.edges.some(edge=>edge.actionTestIds?.includes(test.id)))).filter(test=>visitIds!==undefined||visibleOperation(test));if(visitIds&&visitIndex===0)operations.push(...node.tests.filter(test=>!visitIds.includes(test.id)&&destinationWarning(test)));const preview=visit&&newStep?.pathId===pathId&&newStep.visitId===visit.id?appendVisitStep(graph!,pathId,visit.id,newStep.test):graph!;if(preview!==graph)operations.push(newStep!.test);const visitStepRows=operations.filter(test=>!!visit&&!destinationWarning(test)&&!(!test.check&&staysOnScreen(test.id)));const storedListFocus=visit&&stepListFocus?.visitId===visit.id&&visitStepRows.some(item=>item.id===stepListFocus.id)?stepListFocus.id:undefined;const listStopId=storedListFocus??(visitStepRows.some(item=>item.id===expandedRow)?expandedRow:visitStepRows[0]?.id);const checks=operations.filter(test=>test.check);const taps=operations.filter(test=>!test.check);return <fieldset className={edge?'canvas-checks canvas-navigation-actions':'canvas-checks'} disabled={disabled&&!runLocked}>
 {scenarioMode&&!edge&&path?.screenId&&!path.finished&&(visitIndex===undefined||visitIndex===path.edgeIds.length)&&visitScreenId(graph!,path,path.edgeIds.length)===screenId&&graph!.edges.filter(edge=>edge.from===screenId&&!path.edgeIds.includes(edge.id)).map(edge=><button key={edge.id} aria-label={'Append connection '+edge.responseCondition} onClick={()=>perform(()=>appendConnection(edge.id))}>Continue → {graph!.screens.find(screen=>screen.id===edge.to)?.title} · {edge.responseCondition}</button>)}{scenarioMode&&!edge&&(visitIndex===undefined||visitIndex===0)&&<button aria-label={'Use '+node.title+' as scenario start'} disabled={!path||path.screenId===screenId} onClick={()=>perform(()=>setScenarioStart(screenId))}>{path?.screenId===screenId?'Scenario start':'Use as scenario start'}</button>}
 {edge&&!scenarioMode&&<><legend>Actions to reach {graph!.screens.find(screen=>screen.id===edge.to)?.title??'Missing screen'}</legend><details className="connection-name"><summary>Connection name</summary><input aria-label={'Connection name '+edge.id} value={edge.responseCondition} maxLength={300} onChange={event=>onChange({...graph!,edges:graph!.edges.map(item=>item.id===edge.id?{...item,responseCondition:event.target.value}:item)})}/></details></>}
 {operations.map((test,index)=>{const selector=test.check??test.tap??backControl(test);const stepIndex=visitIds?(visitIds.includes(test.id)?visitIds.indexOf(test.id):visitIds.length):index;const name=edge&&!scenarioMode?edge.responseCondition+' action '+(index+1):(!test.check?'Action '+(taps.indexOf(test)+1):'Check '+(checks.indexOf(test)+1));const owner=visitIds?.includes(test.id)?visit:undefined;const stepRun=owner?runView?.stepStatus(owner.id,test.id):undefined;const stays=!test.check&&staysOnScreen(test.id);if(visit&&!destinationWarning(test)&&!stays)return <Fragment key={test.id}>{renderAnchored(scriptsBefore(test.id,visit.id),orderedSteps().find(item=>item.id===test.id&&item.visitId===visit.id)?.globalIndex,visit.id)}<VisitStep key={test.id} graph={preview} pathId={pathId} visitId={visit.id} test={test} index={stepIndex} name={name} screenId={screenId} last={stepIndex>=(visitIds?.length??operations.length)-1} isNew={newStep?.test.id===test.id} moveDisabled={disabled||runLocked||!!newStep} editing={!runLocked&&expandedRow===test.id} onEdit={()=>{if(runLocked)return;if(!newStep||newStep.test.id===test.id){setExpandedRow(test.id);setStepListFocus({visitId:visit.id,id:test.id});}}} onClose={()=>setExpandedRow('')} onSave={(draft,to,connection,title)=>saveVisitStep(screenId,visit.id,draft,to,connection,title)} onDestinationChange={to=>destinationChange(screenId,test,visit.id,to)} onCreateDestination={title=>createDestination(screenId,test,visit.id,title)} onMoveAbove={()=>perform(()=>{const next=moveAboveNavigation(graph!,pathId,visit.id,test.id);changeChecks(next,true);setAnnouncement('Step moved to position '+(routeVisits(next,next.paths.find(item=>item.id===pathId)! ).find(item=>item.id===visit.id)!.operationIds!.indexOf(test.id)+1)+', above navigating actions.');})} onMove={direction=>{const neighbor=visitIds![stepIndex+direction];if(neighbor)moveOperation(screenId,test.id,neighbor,visit.id);}} onDelete={()=>newStep?.test.id===test.id?discardVisitStep(visit.id):deleteOperation(test,visit.id)} onDiscard={()=>perform(()=>discardVisitStep(visit.id))} dropPosition={dropTarget?.visitId===visit.id&&dropTarget.id===test.id?(dropTarget.after?'after':'before'):undefined} onDragStart={()=>{dragging.current={visitId:visit.id,id:test.id};}} onDragEnd={endDrag} onDragLeave={()=>setDropTarget(undefined)} onDragOver={after=>{if(disabled||runLocked||newStep||dragging.current?.visitId!==visit.id)return false;setDropTarget({visitId:visit.id,id:test.id,after});return true;}} onDrop={after=>{
 const source=dragging.current;endDrag();if(disabled||runLocked||newStep||!source||source.visitId!==visit.id)return;
 perform(()=>{const from=visitIds!.indexOf(source.id);const insertion=stepIndex+(after?1:0);const position=insertion-(from<insertion?1:0);const next=reorderVisitStep(graph!,pathId,visit.id,source.id,position);if(next===graph)return;changeChecks(next,true);focusStep.current={visitId:visit.id,id:source.id};setAnnouncement('Step '+(from+1)+' moved to position '+(position+1)+'.');});
 }} picker={picker} sourceYaml={yaml} cardPosition={cards?.picker} onCardPosition={position=>onCardPosition?.('picker',position)} runLocked={runLocked} runStatus={stepRunStatus(visit.id,test.id)} showDraftErrors={draftInvalid} listTabStop={test.id===listStopId} onListFocus={id=>setStepListFocus({visitId:visit.id,id})}/></Fragment>;return <div key={test.id} className="canvas-operation" data-operation-id={test.id}>
 {destinationWarning(test)&&<div className="destination-warning" role="status"><p id={apiId+'-missing-'+test.id}>⚠ "{test.label}" has no destination. Choose a screen, or set it to Stays on this screen.</p><button disabled={runLocked} aria-describedby={apiId+'-missing-'+test.id} onClick={event=>openDestination(event.currentTarget,test.id)}>Choose destination</button></div>}
 {test.check&&!test.check.value&&<p className="field-hint">Screen condition: choose what must be visible or absent when this screen is reached.</p>}
 {stepRun&&<RunStatusBadge status={stepRun}/>}
 <details inert={runLocked||undefined} open={expandedRow===test.id?true:undefined} className="canvas-check-row"><summary>{canvasTestLabel(test)}</summary>
 {!test.check&&(!edge||scenarioMode)&&<DestinationSelect name={name} graph={graph!} unresolved={missingDestination(test.id)} value={graph!.edges.find(item=>item.from===screenId&&edgeActions(item).includes(test.id))?.to??''} onChange={to=>destinationChange(screenId,test,owner?.id,to)} onCreate={title=>createDestination(screenId,test,owner?.id,title)}/>}
 {scenarioMode&&!test.check&&graph!.edges.filter(edge=>edge.from===screenId&&edgeActions(edge).includes(test.id)&&edgeActions(edge)[0]===test.id).map(edge=><details key={edge.id} className="connection-name"><summary>Connection name</summary><input aria-label={'Connection name '+edge.id} value={edge.responseCondition} maxLength={300} onChange={event=>onChange({...graph!,edges:graph!.edges.map(item=>item.id===edge.id?{...item,responseCondition:event.target.value}:item)})}/></details>)}
 {test.check&&<select aria-label={`${name} visibility`} value={test.check.visibility} onChange={event=>updateCheck(screenId,test.id,{visibility:event.target.value as ScreenCheck['visibility']},undefined)}><option value="visible">Visible</option><option value="absent">Absent</option></select>}
 {selector&&<><select aria-label={`${name} target`} value={selector.target} onChange={event=>updateCheck(screenId,test.id,{target:event.target.value as ScreenCheck['target']},undefined)}><option value="text">Text</option><option value="id">Element identifier</option></select>
 <input aria-label={`${name} selector`} value={selector.value} maxLength={4000} placeholder="Enter selector" onChange={event=>updateCheck(screenId,test.id,{value:event.target.value},undefined)}/>
 <select aria-label={`${name} matching`} value={selector.match} onChange={event=>updateCheck(screenId,test.id,{match:event.target.value as ScreenCheck['match']},undefined)}><option value="exact">Exact</option><option value="contains">Contains</option><option value="regex">Regex</option></select></>}
 {!test.check&&<select aria-label={`${name} type`} value={test.tap?'tap':test.input!==undefined?'input':'back'} onChange={event=>{const kind=event.target.value;updateOperation(test.id,undefined,item=>({...item,tap:kind==='tap'?{target:'text',match:'exact',value:''}:undefined,input:kind==='input'?'':undefined,back:kind==='back'?true:undefined,backSelector:kind==='back'?{target:'text',match:'exact',value:'Back'}:undefined}));}}><option value="tap">Tap</option><option value="input">Input text</option><option value="back">Back</option></select>}
 {test.input!==undefined&&<input aria-label={`${name} text`} value={test.input} maxLength={4000} onChange={event=>updateOperation(test.id,undefined,item=>({...item,input:event.target.value}))}/>}
 <button aria-label={`Move ${name.toLowerCase()} up`} disabled={index===0} onClick={()=>moveOperation(screenId,test.id,operations[index-1].id,undefined)}>↑</button>
 <button aria-label={`Move ${name.toLowerCase()} down`} disabled={index===operations.length-1} onClick={()=>moveOperation(screenId,test.id,operations[index+1].id,undefined)}>↓</button>
 {scenarioMode&&!visit&&scenarios.length>0&&membershipControl(test)}
 <button className="canvas-delete-operation" title="Delete" aria-label={`Delete ${name.toLowerCase()}`} onClick={()=>deleteOperation(test,undefined)}><DeleteIcon/></button>
 </details>
 </div>;})}
 {edge&&<button aria-label={'Add action to connection '+edge.responseCondition} disabled={operations.length>=30||node.tests.length>=600} onClick={()=>perform(()=>addAction(screenId,edge.id))}>Add action</button>}
 {!edge&&<>{!scenarioMode&&graph!.edges.filter(edge=>edge.from===screenId&&edge.actionTestIds!==undefined).map(edge=><div key={edge.id}>{renderChecks(screenId,edge.id)}</div>)}{visit&&renderAnchored(pendingScripts(visit.id),orderedSteps().length,visit.id)}{visit&&renderFlowScripts(visit.id)}{visit?(!runLocked&&<AddStepMenu disabled={!!newStep||operations.length>=30||node.tests.length>=600} includeScript={offersScript(visit.id)} onAdd={command=>perform(()=>addVisitStep(visit.id,command))}/>):<><button aria-label={'Add action to '+node.title} disabled={operations.length>=30||node.tests.length>=600} onClick={()=>perform(()=>addAction(screenId,undefined,visitIndex))}>Add action</button>
 <button aria-label={'Add check to '+node.title} disabled={operations.length>=30||node.tests.length>=600} onClick={()=>perform(()=>addCheck(screenId,visitIndex))}>Add check</button></>}
{scenarioMode&&!visit&&scenarioId&&node.tests.some(test=>isAuthored(test)&&!visibleOperation(test))&&<details className="unused-operations"><summary>Use existing actions/checks</summary>{node.tests.filter(test=>isAuthored(test)&&!visibleOperation(test)).map(test=><div key={test.id}><p>{canvasTestLabel(test)}</p>{membershipControl(test)}</div>)}</details>}
</>}
 </fieldset>;}
 function renderVisitSections(screenId:string){
  if(!scenarioMode||!path?.screenId)return renderChecks(screenId);
  const node=graph!.screens.find(screen=>screen.id===screenId)!;
  const visits=routeVisits(graph!,path).map((visit,index)=>({visit,index})).filter(({index})=>visitScreenId(graph!,path,index)===screenId);
  if(!visits.length)return <button className="visit-start-button" disabled={disabled} aria-label={'Use '+node.title+' as scenario start'} onClick={()=>perform(()=>setScenarioStart(screenId))}>Use as scenario start</button>;
  const expanded=expandedVisitId(screenId);
  const unresolvedTargets=flowElementSteps(graph!,path.id).filter(step=>step.unresolved).length;
  return <>{unresolvedTargets>0&&<button type="button" className="resolve-from-simulator" data-testid="resolve-from-simulator" aria-disabled={runLocked||!picker?.deviceId||undefined} title={runLocked?runLockReason:!picker?.deviceId?'Connect a simulator before resolving targets.':undefined} onClick={()=>{if(runLocked||!picker?.deviceId)return;setBindOpen(true);}}>Resolve from simulator</button>}{draftInvalid&&<p className="inspector-draft-notice" role="status">⚠ Draft kept, not valid yet</p>}{visits.map(({visit,index})=>{const visitRun=runView?.visitStatus(visit.id);return <section key={visit.id} className={'canvas-visit-section '+(expanded===visit.id?'selected-visit':'')} aria-label={'Visit '+(index+1)+' · '+node.title+' operations'} data-visit-id={visit.id}><button className="visit-section-heading" aria-expanded={expanded===visit.id} aria-controls={expanded===visit.id?apiId+'-visit-'+visit.id:undefined} onClick={()=>{setSelected(screenId);setSelectedVisit(visit.id);}}><span className="visit-disclosure" aria-hidden="true">{expanded===visit.id?'▾':'▸'}</span><span>Visit {index+1} · {node.title}<small>{scenarios.find(item=>item.id===scenarioId)?.name}</small></span>{visitRun&&<RunStatusBadge status={visitRun}/>}</button>{expanded===visit.id&&<div className="visit-section-body" id={apiId+'-visit-'+visit.id}>{visit.operationIds?.filter(id=>!node.tests.some(test=>test.id===id)).map(id=><div className="visit-step-repair" key={id}><p>This step belongs to the previous destination: {graph!.screens.flatMap(screen=>screen.tests).find(test=>test.id===id)?.label??'Missing step'}. Remove it or restore the destination.</p><button disabled={disabled||runLocked} onClick={()=>perform(()=>changeChecks(updateVisitOperations(freezeVisitOperations(graph!),pathId,visit.id,visit.operationIds!.filter(item=>item!==id))))}>Remove from this visit</button></div>)}{reviewNotice&&expanded===visit.id&&<p className="destination-review-notice" role="status">{reviewNotice}</p>}<p className="sr-only" role="status">{announcement}</p>{renderChecks(screenId,undefined,index)}</div>}</section>;})}</>;
 }
 function screenVisits(screenId:string){return graph&&scenarioMode&&path?.screenId?routeVisits(graph,path).map((visit,index)=>({visit,index})).filter(({index})=>visitScreenId(graph!,path,index)===screenId):[];}
 function expandedVisitId(screenId:string){const visits=screenVisits(screenId);const active=runView?.activeVisitId?visits.find(({visit})=>visit.id===runView.activeVisitId):undefined;return (active??visits.find(({visit})=>visit.id===selectedVisit)??visits[0])?.visit.id;}
 const inspectedVisit=selected?screenVisits(selected).find(({visit})=>visit.id===expandedVisitId(selected)):undefined;
 const visitEdge=inspectedVisit&&path?graph?.edges.find(edge=>edge.id===(path.edgeIds[inspectedVisit.index]??path.edgeIds[inspectedVisit.index-1])):undefined;
 const statusEdge=runView?.activeEdgeId?graph?.edges.find(edge=>edge.id===runView.activeEdgeId):undefined;
 const highlightedEdge=statusEdge||(linkedEdgeId&&graph?.edges.find(edge=>edge.id===linkedEdgeId))||visitEdge;
 const statusVisit=runView?.activeVisitId&&path?routeVisits(graph!,path).map((visit,index)=>({visit,index})).find(item=>item.visit.id===runView.activeVisitId):undefined;
 const highlightNote=highlightedEdge&&((statusVisit||inspectedVisit)?'Visit '+((statusVisit??inspectedVisit)!.index+1)+'’s edge, ':'')+(graph!.screens.find(screen=>screen.id===highlightedEdge.from)?.title??'Missing screen')+' → '+(graph!.screens.find(screen=>screen.id===highlightedEdge.to)?.title??'Missing screen')+(highlightedEdge.responseCondition?' · '+highlightedEdge.responseCondition:'')+', is highlighted on the main canvas.';
 function addScreen(title:string,x=60+(graph!.screens.length%7)*370,y=60+Math.floor(graph!.screens.length/7)*260){
  if(!title.trim())throw new Error('Name the screen.');
  if(graph!.screens.length>=40)throw new Error('This canvas supports up to 40 screens.');
  const id=identity();const initialPath=!scenarioMode&&graph!.screens.length===0?{id:identity(),name:title.trim()+' checks',screenId:id,edgeIds:[]}:undefined;
  onChange({...graph!,screens:[...graph!.screens,{id,title:title.trim(),x,y,tests:[]}],paths:initialPath?[...graph!.paths,initialPath]:graph!.paths});
  if(initialPath)onPathChange(initialPath.id);setSelected(id);
 }
 function deleteScreen(id:string){requestDeletion({kind:'screen',id});}
 function addAction(screenId:string,edgeId?:string,visitIndex?:number){
  const node=graph!.screens.find(screen=>screen.id===screenId)!;
  const canvas=freezeVisitOperations(graph!);
  const outgoing=canvas.edges.filter(edge=>edge.from===screenId);
  const edge=canvas.edges.find(edge=>edge.id===edgeId)??(visitIndex!==undefined?canvas.edges.find(edge=>edge.id===path?.edgeIds[visitIndex]):scenarioMode&&outgoing.length===1?outgoing[0]:undefined);
  const test={...draftNavigationAction(),scenarioIds:scenarioMode&&scenarioId?[scenarioId]:undefined};
  const ids=edge?edgeActions(edge):[];const last=node.tests.findIndex(item=>item.id===ids.at(-1));
  const tests=[...node.tests];tests.splice(last<0?tests.length:last+1,0,test);
  let next={...canvas,screens:canvas.screens.map(screen=>screen.id===screenId?{...screen,tests}:screen),edges:canvas.edges.map(item=>item.id===edge?.id?{...item,actionTestId:ids.length?item.actionTestId:test.id,actionTestIds:[...ids,test.id]}:item)};
  if(visitIndex!==undefined&&path){const current=next.paths.find(item=>item.id===pathId)!;const visit=routeVisits(next,current)[visitIndex];next=updateVisitOperations(next,pathId,visit.id,[...visitOperations(next,current,visitIndex),test.id]);setSelectedVisit(visit.id);setSelected(screenId);}
  const connected=edge?connectCanvasAction(next,screenId,test.id,edge.to,pathId):{graph:next,pathId};
  changeChecks(connected.graph);onPathChange(connected.pathId);
  setExpandedRow(test.id);
 }
 function associate(){if(!graph||!screen||referenceIndex===''||!entry)throw new Error('Choose a screen and a current YAML reference.');const test={id:repairTest||identity(),label:testLabel.trim()||entry.label,role,reference:{kind:entry.kind,file:entry.file,index:entry.index,actionId:entry.actionId,fingerprint:entry.fingerprint}};onChange({...graph,screens:graph.screens.map(item=>item.id===screen.id?{...item,tests:repairTest?item.tests.map(existing=>existing.id===repairTest?test:existing):[...item.tests,test]}:item)});setRepairTest('');setTestLabel('');}
 async function image(screenId:string,file?:File){if(!graph||!file)return;try{if(!['image/png','image/jpeg'].includes(file.type)||file.size>250_000)throw new Error('Use a PNG/JPEG reference up to 250 KB.');const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('Reference image could not be read.'));reader.readAsDataURL(file);});const latest=currentGraph.current;if(!latest||!latest.screens.some(item=>item.id===screenId))return;onChange({...latest,screens:latest.screens.map(item=>item.id===screenId?{...item,referenceScreenshot:data}:item)});setError('');}catch(error){setError((error as Error).message);}}
 const selectedOperationIds=graph&&path?.screenId?new Set(routeVisits(graph,path).flatMap((_visit,index)=>visitOperations(graph!,path,index))):undefined;
 const boardGraph=graph&&scenarioMode&&scenarioId?{...graph,screens:graph.screens.map(screen=>({...screen,tests:screen.tests.filter(test=>!isAuthored(test)||(selectedOperationIds?selectedOperationIds.has(test.id):visibleOperation(test)))}))}:graph;
 const visibleDiagnostics=referenceDiagnostics.filter(item=>!scenarioMode||!scenarioId||['yaml','flows','automation',pathId].includes(item.ownerId)||graph?.screens.some(screen=>screen.id===item.ownerId||screen.tests.some(test=>test.id===item.ownerId&&visibleOperation(test)))||path?.edgeIds.includes(item.ownerId));
 return <section className="canvas-editor" aria-labelledby="canvas-heading"><div className="label-row"><div><h2 id="canvas-heading">Screen test canvas</h2><p className="field-hint">Add nodes on the canvas. Select a node, or press Enter on it, to edit its actions and checks in the inspector. Right-click a node for info.</p></div>{!scenarioMode&&<button className="confirm" disabled={disabled} onClick={()=>{onChange(graph?undefined:emptyCanvas());onPathChange('');}}>{graph?'Disable canvas':'Create screen canvas'}</button>}</div>
 {scenarioMode&&<section ref={sequenceBar} className="scenario-sequence-bar" aria-label="Sequence builder">
 <svg className="sequence-scenario-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg>
 <div className="sequence-scenario-copy">
 <p className="sequence-scenario-name" data-testid="sequence-scenario-name">{sequenceTitle??(scenarios.length===0?'No scenarios':(scenarios.find(item=>item.id===scenarioId)?.name??path?.name))}</p>
 {scenarios.length===0&&<p className="sequence-empty-hint">Create one to start a sequence</p>}
 {runScripts?.scrubFailed&&<p className="run-scrub-failed" data-testid="evidence-scrub-failed" role="alert">{SCRUB_FAILED_TEXT}</p>}
 {runScripts&&!runScripts.scrubFailed&&runScripts.failedAtScript&&<p className="run-script-stop" data-testid="failed-at-script">✕ Failed at Run script</p>}
 {path&&<div className="sequence-trail">
 <ol aria-label="Scenario sequence">{path.screenId&&routeVisits(graph!,path).map((visit,index)=>{const id=visitScreenId(graph!,path,index);const title=graph!.screens.find(screen=>screen.id===id)?.title??'Missing screen';return <li key={visit.id}><button className="sequence-step" aria-label={'Visit '+(index+1)+' · '+title} aria-pressed={selectedVisit===visit.id} onClick={()=>{setSelected(id??'');setSelectedVisit(visit.id);}}>{index+1} · {title}</button></li>;})}</ol>
 {path.screenId&&routeVisits(graph!,path).length>0&&<span className="sequence-separator" aria-hidden="true">&gt;</span>}
 <button className="sequence-finish" title={path.finished?'Finished · finite end saved':'Choose the next connection at the current end'} disabled={disabled||!path.screenId} onClick={()=>onChange({...graph!,paths:graph!.paths.map(item=>item.id===pathId?{...item,finished:!item.finished}:item)})}>{path.finished?'Resume sequence':'Finish sequence'}</button>
 </div>}
 </div>
 {!!runScripts?.trustLoadFailed&&!!runScripts.rows.length&&<div className="sequence-trust"><p className="trust-load-warning" data-testid="trust-load-failed">{TRUST_LOAD_TEXT} · <button type="button" className="trust-load-retry" data-testid="trust-load-retry" onClick={()=>runScripts.onRetryTrust?.()}>↻ Retry</button></p></div>}
 {!!runScripts?.trustBlockCount&&!runScripts.trustLoadFailed&&<div className="sequence-trust"><p className="run-blocked" data-testid="run-blocked">{runBlockedLabel(runScripts.trustBlockCount)}</p><button type="button" className="primary" aria-label="Run scenario" disabled={!onRun||disabled||runLocked} onClick={()=>onRun?.()}>▶ Run</button></div>}
 {scenarioId&&knowledge&&<KnowledgeScenarioControl token={knowledge.token} workspaceId={knowledge.workspaceId} scenarioId={scenarioId} scenarioName={scenarios.find(item=>item.id===scenarioId)?.name??sequenceTitle??''} scenariosOpen={panelOpen} panels={{open:panels.open==='unused'||panels.open==='health'?null:panels.open,openPanel:panels.openPanel,closePanel:panels.closePanel}} onOpen={claimInfo} offer={knowledge.offer} pulse={knowledge.pulse} freshnessHint={knowledge.freshnessHint} serverContext={knowledge.serverContext} onServerContextShown={knowledge.onServerContextShown}/>}
 <button type="button" ref={scenarioTrigger} className="scenario-bar-trigger" data-testid="scenario-bar-trigger" aria-label="Scenarios" title="Scenarios" aria-haspopup="dialog" aria-expanded={panelOpen} aria-controls={scenarioPanelId} onClick={()=>panelOpen?closeScenarioPanel():openScenarioPanel()}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6h10M4 11h10M4 16h6"/><path d={panelOpen?'M15 17l2.5-2.5 2.5 2.5':'M15 14.5l2.5 2.5 2.5-2.5'}/></svg></button>
 </section>}
 {panelOpen&&isValidElement(scenarioPanel)&&cloneElement(scenarioPanel as React.ReactElement<ScenarioDetailsProps>,{open:true,onClose:closeScenarioPanel,anchor:sequenceBar,id:scenarioPanelId})}
 {graph&&<>
 {!scenarioMode&&<div className="canvas-route-bar"><label htmlFor={apiId+'-path'}>Scenario path</label><select id={apiId+'-path'} value={pathId} disabled={disabled} onChange={event=>onPathChange(event.target.value)}><option value="">Explicitly select a route</option>{graph.paths.map(path=><option key={path.id} value={path.id}>{path.name}</option>)}</select><span>{path?.edgeIds.length??0} selected transitions</span></div>}
 
 <CanvasBoard draftOverlay={draftOverlay} draftReview={draftReview} onDraftPlace={onDraftPlace} onDraftMove={onDraftMove} versionPreview={versionPreview} hideInspector={hideInspector||panels.open==='versions'||panels.open==='info'||panels.open==='settings'||panels.open==='results'||panels.open==='unused'||panels.open==='health'} inspectorYielded={inspectorYielded||panelOpen} initialView={initialView} onViewportChange={next=>{viewport.current=next;onViewChange?.({...next,selectedScreenId:selected,selectedVisitId:selectedVisit});}} highlightedEdgeId={highlightedEdge?.id} inspectorNote={highlightNote||undefined} onCloseInspector={()=>{setSelected('');setSelectedVisit('');}} onAppend={scenarioMode&&path?.screenId&&!path.finished&&!disabled&&!runLocked?id=>perform(()=>appendScreen(id)):undefined} graph={boardGraph!} pathId={pathId} result={scenarioMode?undefined:canvasResult} selected={selected} onRun={disabled||runLocked?undefined:onRun} onViewYaml={yaml!==undefined&&onYamlChange?(opener)=>{yamlOpener.current=opener;setYamlHost(true);setYamlOpen(true);}:undefined} viewYamlLocked={runLocked} onUnusedConnections={disabled?undefined:()=>openPanel('unused')} unusedLocked={runLocked} onAdd={disabled||runLocked?undefined:(x,y)=>perform(()=>addScreen('New screen',x,y))} onRename={disabled||runLocked?undefined:(id,title)=>onChange({...graph,screens:graph.screens.map(screen=>screen.id===id?{...screen,title}:screen)})} onInfo={disabled?undefined:id=>{setNodeInfoId(id);setSelected(id);setError('');}} onDelete={disabled||runLocked?undefined:deleteScreen} onSelect={id=>{setSelected(id);setSelectedVisit(path?routeVisits(graph,path).find((visit,index)=>visitScreenId(graph,path,index)===id)?.id??'':'');setRepairTest('');}} renderInspector={yaml!==undefined&&onYamlChange?renderVisitSections:undefined} onMove={disabled||runLocked?undefined:(id,x,y)=>onChange({...graph,screens:graph.screens.map(screen=>screen.id===id?{...screen,x,y}:screen)})} onRemoveCapture={disabled||runLocked?undefined:id=>onChange({...graph,screens:graph.screens.map(screen=>screen.id===id?{...screen,referenceScreenshot:undefined}:screen)})}/>
 {!scenarioMode&&<p className="field-hint">The selected route runs initial checks, ordered connection actions, then destination checks. Other branches are not selected automatically. Unassociated YAML commands remain in execution. Results map after the run; live per-step reporting remains unavailable. Declared setup and checkpoint-specific handler outcomes map after completion.</p>}
 {!scenarioMode&&<div className="canvas-inspectors">{Boolean(testLabel||from||to||action||assertion||condition||pathName||nextEdge)&&<button onClick={()=>{setTestLabel('');setFrom('');setTo('');setAction('');setAssertion('');setCondition('');setPathName('');setNextEdge('');}}>Cancel canvas drafts</button>}<fieldset disabled={disabled}><legend>Advanced YAML associations</legend>
 {!screen&&<p className="field-hint">Select a node on the canvas to edit its YAML associations.</p>}
 {screen&&<>

 <details open={!scenarioMode}><summary>Advanced associations</summary><label htmlFor={apiId+'-repair'}>Associated test to repair</label><select id={apiId+'-repair'} value={repairTest} onChange={event=>{setRepairTest(event.target.value);const test=screen.tests.find(test=>test.id===event.target.value);if(test){setTestLabel(test.label);setRole(test.role);}setReferenceIndex('');}}><option value="">Add a new association</option>{screen.tests.map(test=><option key={test.id} value={test.id}>{canvasTestLabel(test)}</option>)}</select>
 <label htmlFor={apiId+'-test-label'}>Test label</label><input id={apiId+'-test-label'} value={testLabel} onChange={event=>setTestLabel(event.target.value)} maxLength={120}/><label htmlFor={apiId+'-role'}>Test role</label><select id={apiId+'-role'} value={role} onChange={event=>setRole(event.target.value as CanvasTest['role'])}><option value="test">Test</option><option value="action">Triggering action</option><option value="assertion">Destination / shared assertion</option><option value="setup">Setup reference</option><option value="handler">Handler reference</option></select>
 <label htmlFor={apiId+'-yaml-reference'}>Executable YAML reference</label><select id={apiId+'-yaml-reference'} value={referenceIndex} onChange={event=>{setReferenceIndex(event.target.value);const chosen=catalog[Number(event.target.value)];if(chosen?.kind==='setup')setRole('setup');if(chosen?.kind==='handler')setRole('handler');}}><option value="">Choose an explicit command or reusable flow</option>{catalog.map((entry,index)=><option key={entry.kind+entry.file+(entry.index??'')+(entry.actionId??'')} value={index}>{entry.label}{entry.assertion?' · assertion':''}</option>)}</select>{referenceIndex!==''&&entry&&<pre>{entry.preview}</pre>}<button className="confirm" onClick={()=>perform(associate)}>{repairTest?'Explicitly relink test':'Associate test'}</button>
 <details><summary>Discover this screen’s reusable tests</summary>{screen.tests.map(test=><div key={test.id}><strong>{test.label}</strong><p>{test.role} · {referenceLabel(test.reference)}</p>{referenceDiagnostics.filter(item=>item.ownerId===test.id).map((item,index)=><p className="reference-error" key={index}>{item.detail}</p>)}</div>)}</details></details>
 </>}
 </fieldset>
 {!scenarioMode&&<><fieldset disabled={disabled}><legend>Connect expected screens</legend><label htmlFor={apiId+'-from'}>Source screen</label><select id={apiId+'-from'} value={from} onChange={event=>{setFrom(event.target.value);setAction('');}}><option value="">Choose source</option>{graph.screens.map(screen=><option key={screen.id} value={screen.id}>{screen.title}</option>)}</select><label htmlFor={apiId+'-action'}>Triggering YAML test</label><select id={apiId+'-action'} value={action} onChange={event=>setAction(event.target.value)}><option value="">Choose source test</option>{graph.screens.find(screen=>screen.id===from)?.tests.filter(test=>!test.check).map(test=><option key={test.id} value={test.id}>{canvasTestLabel(test)}</option>)}</select>
 <label htmlFor={apiId+'-to'}>Expected destination</label><select id={apiId+'-to'} value={to} onChange={event=>{setTo(event.target.value);setAssertion('');}}><option value="">Choose destination</option>{graph.screens.map(screen=><option key={screen.id} value={screen.id}>{screen.title}</option>)}</select><label htmlFor={apiId+'-assert'}>Destination assertion / reusable flow</label><select id={apiId+'-assert'} value={assertion} onChange={event=>setAssertion(event.target.value)}><option value="">Choose destination test</option>{graph.screens.find(screen=>screen.id===to)?.tests.filter(test=>!test.tap).map(test=><option key={test.id} value={test.id}>{canvasTestLabel(test)}</option>)}</select>
 <label htmlFor={apiId+'-condition'}>Response condition / transition explanation</label><input id={apiId+'-condition'} value={condition} onChange={event=>setCondition(event.target.value)} placeholder="Example: HTTP 500 → maintenance" maxLength={300}/><button className="confirm" onClick={()=>perform(()=>{if(!from||!to||!action||!assertion||!condition.trim())throw new Error('Choose both screens, tests and response condition.');onChange(appendCanvasConnection(graph,{id:identity(),from,to,actionTestId:action,assertionTestId:assertion,responseCondition:condition.trim()},pathId));setFrom('');setTo('');setAction('');setAssertion('');setCondition('');})}>Connect screens</button>
 <ul className="canvas-edge-list">{graph.edges.map(edge=><li key={edge.id}>{graph.screens.find(screen=>screen.id===edge.from)?.title??'Missing screen'} → {graph.screens.find(screen=>screen.id===edge.to)?.title??'Missing screen'}<small>{edge.responseCondition}</small>{yaml!==undefined&&onYamlChange&&edge.actionTestIds===undefined&&renderChecks(edge.from,edge.id)}<button className="text-button" onClick={()=>requestDeletion({kind:'connection',id:edge.id,...(scenarioMode?{pathId}: {})})}>Remove transition</button></li>)}</ul>
 </fieldset>
 <fieldset disabled={disabled}><legend>Choose an explicit route</legend><label htmlFor={apiId+'-path-name'}>New scenario path name</label><input id={apiId+'-path-name'} value={pathName} onChange={event=>setPathName(event.target.value)} maxLength={120}/><button className="confirm" onClick={()=>perform(()=>{if(!pathName.trim())throw new Error('Name the scenario path.');const id=identity();onChange({...graph,paths:[...graph.paths,{id,name:pathName.trim(),screenId:selected||undefined,edgeIds:[]}]});onPathChange(id);setPathName('');})}>Create path</button>
 {path&&<><label>Initial screen<select aria-label="Route initial screen" value={path.screenId??''} onChange={event=>onChange({...graph,paths:graph.paths.map(item=>item.id===path.id?{...item,screenId:event.target.value||undefined}:item)})}><option value="">Choose initial screen</option>{graph.screens.map(screen=><option key={screen.id} value={screen.id}>{screen.title}</option>)}</select></label><label htmlFor={apiId+'-next-edge'}>Next transition in selected path</label><select id={apiId+'-next-edge'} aria-label="Next transition" value={nextEdge} onChange={event=>setNextEdge(event.target.value)}><option value="">Choose a transition</option>{graph.edges.map(edge=><option key={edge.id} value={edge.id}>{graph.screens.find(screen=>screen.id===edge.from)?.title??'?'} → {graph.screens.find(screen=>screen.id===edge.to)?.title??'?'} · {edge.responseCondition}</option>)}</select><button className="confirm" onClick={()=>perform(()=>{if(!nextEdge)throw new Error('Choose the next transition.');onChange({...graph,paths:graph.paths.map(item=>item.id===path.id?{...item,...appendRouteTransition(graph,item,nextEdge)}:item)});setNextEdge('');})}>Append transition to path</button><ol>{path.edgeIds.map((id,index)=><li key={index}>{graph.edges.find(edge=>edge.id===id)?.responseCondition??'Missing transition'}<small>{edgeActions(graph.edges.find(edge=>edge.id===id)??{actionTestId:''}).map(id=>graph.screens.flatMap(screen=>screen.tests).find(test=>test.id===id)).map(test=>test?canvasTestLabel(test):'Missing action').join(' → ')}</small> <button className="text-button" onClick={()=>requestDeletion({kind:'connection',id,pathId:path.id,visitId:routeVisits(graph,path)[index].id})}>Remove from path</button></li>)}</ol></>}
 {path&&<div className="canvas-visits">{routeVisits(graph,path).map((visit,index)=>{
 const screenId=visitScreenId(graph,path,index);
 if(visit.operationIds!==undefined)return <fieldset key={visit.id}><legend>Visit {index+1} · {graph!.screens.find(screen=>screen.id===screenId)?.title??'Missing screen'}</legend><p>Edit this visit’s actions and checks in its node section using the contextual canvas.</p></fieldset>;
 const checks=screenChecks(graph,screenId);const selected=visitChecks(graph,path,index);
 function choose(checkIds?:string[]){onChange({...graph!,paths:graph!.paths.map(item=>item.id===path!.id?{...item,visits:routeVisits(graph!,item).map(entry=>entry.id===visit.id?{...entry,checkIds}:entry)}:item)});}
 return <fieldset key={visit.id} aria-label={'Visit '+(index+1)}><legend>Visit {index+1} · {graph!.screens.find(screen=>screen.id===screenId)?.title??'Missing screen'}</legend>
 <select aria-label={'Visit '+(index+1)+' checks'} value={visit.checkIds===undefined?'all':'subset'} onChange={event=>choose(event.target.value==='all'?undefined:selected)}><option value="all">All screen checks</option><option value="subset">Selected checks only</option></select>
 {visit.checkIds!==undefined&&<>{checks.map(test=><label key={test.id}><input type="checkbox" aria-label={'Visit '+(index+1)+' check '+(test.check?.value||test.label)} checked={selected.includes(test.id)} onChange={event=>choose(event.target.checked?[...selected,test.id]:selected.filter(id=>id!==test.id))}/>{canvasTestLabel(test)}</label>)}{selected.filter(id=>!checks.some(test=>test.id===id)).map(id=><p key={id} className="notice error">Missing check: {id} <button onClick={()=>choose(selected.filter(item=>item!==id))}>Remove stale selection</button></p>)}</>}
 </fieldset>;
 })}</div>}
 </fieldset></>}</div>}
 {visibleDiagnostics.length>0&&<div className="notice error" role="alert"><strong>{scenarioMode?'Before running':'References need review'}</strong>{visibleDiagnostics.map((diagnostic,index)=>{const label=graph.screens.flatMap(screen=>screen.tests).find(test=>test.id===diagnostic.ownerId)?.label??graph.screens.find(screen=>screen.id===diagnostic.ownerId)?.title??graph.edges.find(edge=>edge.id===diagnostic.ownerId)?.responseCondition??graph.paths.find(path=>path.id===diagnostic.ownerId)?.name??diagnostic.ownerId;return <p key={index}>{scenarioMode&&(scenarios.find(item=>item.id===scenarioId)?.name??'Selected scenario')+' · '}{label}: {diagnostic.detail} <button className="text-button" disabled={disabled} aria-label={'Repair '+label} onClick={()=>repairDiagnostic(diagnostic)}>Repair</button></p>;})}</div>}
 {pending&&<div role="alertdialog" aria-label="Canvas reference warning" aria-modal="true" className="notice canvas-delete-dialog" onKeyDown={event=>{if(event.key==='Escape')setPending(undefined);}}><p>Confirm cleanup: {pending.warnings.join(', ')}. Shared actions/checks used elsewhere will be kept.</p><button autoFocus disabled={disabled||pending.source!==yaml} onClick={()=>perform(()=>{if(yaml!==undefined&&onYamlChange)changeChecks(pending.graph,true);else{setUndo({graph:graph!,after:pending.graph});onChange(pending.graph);}setPending(undefined);})}>Delete anyway</button><button onClick={()=>setPending(undefined)}>Cancel deletion</button></div>}
 {clearPending&&<ClearDestinationDialog title={clearPending.title} visits={clearPending.visits} disabled={disabled||clearPending.source!==yaml} onConfirm={()=>perform(()=>{commitRemoval(clearPending.graph);setClearPending(undefined);setLinkedEdgeId(undefined);setReviewNotice('');setAnnouncement('Removed the link to '+clearPending.title+'.');})} onCancel={()=>setClearPending(undefined)}/>}
 {undoAvailable&&(undo.step?<div className="step-undo-toast" role="status">Step {undo.step.position} deleted · <button aria-label="Undo canvas deletion" onPointerDown={()=>setExpandedRow('')} onClick={undoChange}>Undo</button></div>:<button className="canvas-undo" onPointerDown={()=>setExpandedRow('')} onClick={undoChange}>Undo canvas deletion</button>)}
 {unusedUndo&&JSON.stringify(incomingGraph)===unusedUndo.after&&<div className="step-undo-toast" role="status" data-testid="unused-connections-toast">{unusedUndo.count===1?'1 unused connection removed':unusedUndo.count+' unused connections removed'} · <button type="button" aria-label="Undo unused connection removal" disabled={disabled||runLocked} onClick={undoUnusedRemoval}>Undo</button></div>}
 {incomingGraph&&panels.open==='unused'&&<UnusedConnectionsSheet canvas={incomingGraph} edges={unusedConnections(incomingGraph)} onRemove={removeUnused} onClose={()=>closePanel('unused')}/>}
 {infoScreen&&<NodeInfo screen={infoScreen} disabled={disabled} error={error} onImage={file=>void image(infoScreen.id,file)} onRemove={()=>onChange({...graph,screens:graph.screens.map(screen=>screen.id===infoScreen.id?{...screen,referenceScreenshot:undefined}:screen)})} onClose={()=>{setNodeInfoId('');setError('');}}/>}
 {error&&!infoScreen&&<div className="notice error" role="alert">{error}</div>}
 {yamlHost&&yaml!==undefined&&onYamlChange&&createPortal(<FloatingCard open={yamlOpen} label="YAML" position={cards?.yaml} onPosition={position=>onCardPosition?.('yaml',position)} opener={yamlOpener.current} onClose={()=>setYamlOpen(false)}><YamlEditor yaml={yaml} onChange={onYamlChange} disabled={disabled||runLocked} inputId="yaml-card" deletionWarnings={yamlDeletionWarnings} onDelete={onYamlDelete} reservedLines={reservedLines}/></FloatingCard>,document.body)}
 {bindOpen&&picker&&path&&createPortal(<BindPanel flowName={scenarios.find(item=>item.id===scenarioId)?.name??path.name} steps={flowElementSteps(graph!,pathId)} token={picker.token} deviceId={picker.deviceId} yaml={yaml??''} runLocked={runLocked||picker.disabled} runTone={(visitId,testId)=>runView?.stepStatus(visitId,testId)?.tone} onBind={bindSelectors} onBusy={picker.onBusy} onClose={()=>setBindOpen(false)}/>,document.body)}
 {openScriptId&&runScripts&&(()=>{const row=scriptById(openScriptId);if(!row)return null;const ordered=orderedSteps();const view={...scriptRowView(row,row.flow?[row]:runScripts.rows,ordered,runScripts.trust,runScripts.results,runScripts.running,runScripts.passedRun,runScripts.executionOrder),trustUnknown:!!runScripts.trustLoadFailed};const afterLast=!row.flow&&row.beforeStep.index>=ordered.length;return createPortal(<ScriptEditor row={row} view={view} sourceWorkspace={runScripts.sourceWorkspace} stepNumber={afterLast?ordered.length:row.beforeStep.index+1} afterLast={afterLast} hasMock={runScripts.hasMock} untrustedLeft={runScripts.trustBlockCount} running={runScripts.running} timedOut={runScripts.timedOut} onChange={patch=>{if(row.flow)return;setScriptUndo(undefined);runScripts.onUpdate(row.id,patch);}} onTrust={()=>runScripts.onTrust(row.id)} onStop={runScripts.onStop} onRunAgain={runScripts.onRunAgain} onOpenLog={runScripts.onOpenLog} onClose={closeScript} onYieldInspector={yielded=>setInspectorYielded(current=>current===yielded?current:yielded)}/>,document.body);})()}
 </>}
 </section>;
}
