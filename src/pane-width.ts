/** Keep a dashboard centered in its current pane. Persisted width settings are read-only here. */
export function applyDashboardWidth(root: HTMLElement, percent: number): void {
  Object.assign(root.style,{width:'',maxWidth:'',marginLeft:'',marginRight:''});
  const pane=root.closest<HTMLElement>('.view-content');
  if(!pane||pane.clientWidth<700)return;
  const width=Math.round(pane.clientWidth*percent/100);
  Object.assign(root.style,{width:width+'px',maxWidth:'none',marginLeft:'0px',marginRight:'0px'});
  const center=pane.getBoundingClientRect().left+(pane.clientLeft||0)+(pane.clientWidth-width)/2;
  root.style.marginLeft=Math.round(center-root.getBoundingClientRect().left)+'px';
}
type DashboardWindow=Window & typeof globalThis;
export function watchDashboardWidth(root: HTMLElement, apply: () => void) {
  let owner:DashboardWindow|null=null, pane:HTMLElement|null=null, observer:ResizeObserver|null=null;
  let frame:{win:DashboardWindow,id:number}|null=null, active=true;
  const disconnect=()=>{
    observer?.disconnect(); observer=null;
    owner?.removeEventListener('resize',queue);
    owner=null; pane=null;
  };
  const measure=()=>{
    if(!active)return;
    const nextOwner=root.ownerDocument?.defaultView as DashboardWindow|null;
    const nextPane=root.closest<HTMLElement>('.view-content');
    if(nextOwner!==owner||nextPane!==pane){
      disconnect(); owner=nextOwner; pane=nextPane;
      owner?.addEventListener('resize',queue);
      if(owner?.ResizeObserver){observer=new owner.ResizeObserver(queue);observer.observe(pane??root);}
    }
    apply();
  };
  function queue(){
    if(!active)return;
    const win=root.ownerDocument?.defaultView as DashboardWindow|null;
    if(!win?.requestAnimationFrame){measure();return;}
    if(frame?.win===win)return;
    if(frame)frame.win.cancelAnimationFrame(frame.id);
    frame={win,id:win.requestAnimationFrame(()=>{frame=null;measure();})};
  }
  const hooks=root as HTMLElement & {onWindowMigrated?:(fn:()=>void)=>()=>void;onNodeInserted?:(fn:()=>void)=>()=>void};
  const onMigrate=hooks.onWindowMigrated?.(queue);
  const onInsert=hooks.onNodeInserted?.(queue);
  measure();
  return {queue,dispose(){
    active=false;
    if(frame)frame.win.cancelAnimationFrame(frame.id);
    frame=null;
    disconnect();
    onMigrate?.();
    onInsert?.();
  }};
}
