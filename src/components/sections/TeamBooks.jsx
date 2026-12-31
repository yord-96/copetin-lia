import { flushSync } from 'react-dom';
import { ArrowLeft, ArrowUpRight, PackageOpen, Truck, PackageCheck, RotateCcw, RefreshCw, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../services/api';
import { areasFor, teams, stages, weekOf } from '../../utils/teamBooks';
import { getCashBusinessDate } from '../../utils/cashLedgerOrder';
import './teamBooks.css';

const colors=['#b9500b','#265db9','#7342b8','#09765f'];
const icons=[PackageOpen,Truck,RotateCcw,PackageCheck];
const plural=(n,word)=>n+' '+word+(n===1?'':'s');
function Folder({index,rows,busy,onOpen,buttonRef}) {
  const Icon=icons[index];
  const units=rows.reduce((total,c)=>total+count(c.lines,'qty'),0);
  return <button ref={buttonRef} className="tb-folder" onClick={onOpen}
    style={{'--lane':colors[index]}}
    aria-label={'Abrir '+stages[index]+', '+(busy?'Cargando':plural(rows.length,'contrato'))}>
    <span className="tb-tab">LIBRO 0{index+1}</span>
    <span className="tb-paper" aria-hidden="true"/>
    <span className="tb-cover">
      <span className="tb-between"><Icon size={32} strokeWidth={1.7}/><ArrowUpRight size={21}/></span>
      <strong>{stages[index]}</strong>
      <span className="tb-between tb-stats"><span>{busy?'Cargando…':plural(rows.length,'contrato')}</span>
        <span>{!busy && units+' uds.'}</span></span>
    </span>
  </button>;
}

const actions=['Marcar listo','Registrar entrega','Registrar recojo'];
const fields=['ready','delivered','collected'];
const labels=['Alistó','Entregó','Recogió'];
const shortDate=day=>new Date(day+'T12:00:00Z').toLocaleDateString('es-BO',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'});
const offset=(day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
const count=(lines,key)=>lines.reduce((sum,line)=>sum+line[key],0);
const normalize=value=>value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');

function Record({card,user,onClose,onSave}) {
  const ref=useRef(null);
  const [person,setPerson]=useState(user.fullName||user.username);
  const [note,setNote]=useState('');
  const [all,setAll]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const {stage,lines}=card;
  const pending=lines.map(line=>line.qty-(line[fields[stage]]||0));
  const [values,setValues]=useState(()=>pending.map(()=>0));
  useEffect(()=>{
    const dialog=ref.current;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  async function submit(event){
    event.preventDefault();
    if(saving || stage===3) return;
    if (!all && values.every((v,i)=>Number(v)===pending[i])) {
      setError('Si se completaron todas las unidades, marca la casilla de arriba.');
      return;
    }
    setSaving(true);
    try {
      await onSave({id:card.id,version:card.version,person,note,quantities:all?pending:values.map(Number)});
    } catch(e) {setError(e.message);setSaving(false);}
  }
  return <dialog className="tb-dialog" ref={ref} onCancel={e=>{e.preventDefault();if(!saving)onClose();}}>
    <form onSubmit={submit}>
      <div className="tb-between"><strong>{teams[card.area]} · {stages[stage]}</strong>
        <button type="button" disabled={saving} onClick={onClose}>Cerrar</button></div>
      <h2>#{card.code} · {card.customer}</h2>
      <div className="tb-schedule">
        <div>Entrega<strong>{shortDate(card.delivery)} {card.deliveryTime}</strong></div>
        <div>Recojo<strong>{shortDate(card.pickup)} {card.pickupTime}</strong></div>
      </div>
      {card.address && <p>{card.address}</p>}
      {stage<3 && <>
        <label>{labels[stage]}<input value={person} required maxLength={100} onChange={e=>setPerson(e.target.value)}/></label>
        <label className="tb-check"><input type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/>
          {['Todo listo','Entregó todo','Recogió todo'][stage]}</label>
        {!all && <small>Indica cuántas unidades se registran ahora. El resto seguirá pendiente.</small>}
      </>}
      <div className="tb-items">{lines.map((line,i)=><div key={line.key} className="tb-between">
        <div><strong>{line.name}</strong>{line.observation && <small>{line.observation}</small>}
          <small>{line.qty} contratadas{stage<3 ? ' · '+pending[i]+' pendientes' : ' · Recogidas'}</small></div>
        {stage<3 && !all ? <input aria-label={line.name} type="number" min="0" max={pending[i]} required disabled={!pending[i]}
          value={values[i]} onFocus={e=>e.target.select()} onChange={e=>setValues(values.map((v,j)=>j===i?e.target.value:v))}/>
          : <b>× {stage===3?line.collected:pending[i]}</b>}
      </div>)}</div>
      {stage<3 && <label>Observación{!all?' · Obligatoria para parciales':''}
        <textarea value={note} maxLength={500} rows="2" required={!all} onChange={e=>setNote(e.target.value)}/></label>}
      {stage===3 && !card.history.length && <p>Devolución registrada en Movimiento. No hay registros individuales del área.</p>}
      {card.history.length>0 && <details open={stage===3}><summary>Historial del área ({card.history.length})</summary>
        {card.history.map((event,i)=><article key={i}>
          <strong>{labels[event.stage]} · {event.person} · {event.units} uds. {!event.complete && '· Parcial'}</strong>
          <small>{new Date(event.at).toLocaleString('es-BO',{timeZone:'America/La_Paz'})} · Registró {event.actor}</small>
          {event.details.map(d=>d.quantity+' × '+d.name).join(' · ')}
          {event.note && <p>{event.note}</p>}
        </article>)}</details>}
      {error && <p role="alert">{error}</p>}
      {stage<3 && <button className="tb-primary" disabled={saving}>{saving?'Guardando…':actions[stage]}</button>}
    </form>
  </dialog>;
}

const areaName=id=>teams[id] || 'Otros servicios y artículos';
function byContract(rows){
  const map=new Map();
  for(const row of rows){
    if(!map.has(row.contractId)) map.set(row.contractId,{...row,areas:[],lines:[]});
    const card=map.get(row.contractId);
    card.areas.push(row.area);
    card.lines.push(...row.lines);
  }
  return [...map.values()];
}

function Miniature({row,onOpen,revision}){
  const frame=useRef(null);
  const [html,setHtml]=useState('');
  useEffect(()=>{
    const node=frame.current;
    const resize=new ResizeObserver(()=>node.style.setProperty('--scale',node.clientWidth/850));
    resize.observe(node);
    let active=true;
    api.books.preview(row.contractId).then(doc=>{if(active)setHtml(doc.html);})
      .catch(()=>{if(active)setHtml(null);});
    return ()=>{active=false;resize.disconnect();};
  },[row.contractId,revision]);
  return <button className="tb-card tb-gallery-card" onClick={()=>onOpen({...row,html})}>
    <span className="tb-between"><b>#{row.code}</b><small>{row.delivery && shortDate(row.delivery)}</small></span>
    <strong>{row.customer}</strong>
    <span className="tb-mini" ref={frame}>
      {html ? <iframe sandbox="" title={'Miniatura '+row.code} tabIndex={-1} srcDoc={html}/> :
        html===null?'Vista previa no disponible':'Preparando documento…'}
    </span>
    <span className="tb-tags">{row.areas.map(id=><b key={id}>{areaName(id)}</b>)}</span>
  </button>;
}

function Gallery({rows,onOpen,revision}){
  const [page,setPage]=useState(0);
  const last=Math.max(0,Math.ceil(rows.length/8)-1);
  const current=Math.min(page,last);
  return <>
    {last>0 && <div className="tb-tools tb-pagination">
      <button disabled={!current} onClick={()=>setPage(current-1)}>Anterior</button>
      <strong>{current+1} / {last+1}</strong>
      <button disabled={current===last} onClick={()=>setPage(current+1)}>Siguiente</button>
    </div>}
    {rows.slice(current*8,current*8+8).map(row=><Miniature key={row.contractId} row={row} onOpen={onOpen} revision={revision}/>)}
  </>;
}

function DocumentView({card,rows,onClose}){
  const ref=useRef(null);
  useEffect(()=>{ref.current.showModal();},[]);
  return <dialog className="tb-dialog tb-document" ref={ref} onCancel={onClose} aria-label="Contrato">
    <div className="tb-between"><strong>Contrato #{card.code} · {card.customer}</strong><button onClick={onClose}>Cerrar</button></div>
    <div className="tb-tags">{rows.map(r=><b key={r.area} style={{'--lane':colors[r.stage]}}>{areaName(r.area)} · {stages[r.stage]}</b>)}</div>
    {card.html ? <iframe sandbox="" title={'Contrato '+card.code} srcDoc={card.html}/> : <p>Vista previa no disponible. Cierra y actualiza la mesa.</p>}
  </dialog>;
}

export default function TeamBooks({user,onSignIn}) {
  const areas=areasFor(user);
  const [card,setCard]=useState(null);
  const [opened,setOpened]=useState(null);
  const folders=useRef([]);
  const backButton=useRef(null);
  const desk=useRef(null);
  const motionKey='copetin:motion:'+user.id;
  const [motion,setMotion]=useState(()=> {
    const saved=localStorage.getItem(motionKey);
    return saved===null?!window.matchMedia('(prefers-reduced-motion: reduce)').matches:saved==='on';
  });
  function displayFolder(index,previous){
    const opening=index!==null;
    const source=opening?folders.current[index]:desk.current?.querySelector('.tb-open');
    const from=source?.getBoundingClientRect();
    flushSync(()=>{setOpened(index);setCard(null);});
    const focus=opening?backButton.current:folders.current[previous];
    focus?.focus({preventScroll:true});
    const target=opening?desk.current?.querySelector('.tb-open'):focus;
    if(!target)return;
    if(opening)target.scrollIntoView({block:'start',behavior:'instant'});
    else target.scrollIntoView({block:'nearest',behavior:'instant'});
    if(!from?.width || !target.animate || !motion)return;
    const to=target.getBoundingClientRect();
    const scale=Math.min(1.65,Math.max(.2,from.width/to.width));
    const dx=from.left-to.left+(from.width-to.width*scale)/2;
    const dy=from.top-to.top;
    target.animate([
      {transformOrigin:'top left',transform:'translate('+dx+'px,'+dy+'px) scale('+scale+')',opacity:.45},
      {transformOrigin:'top left',transform:'translate(0,0) scale(1)',opacity:1}
    ],{duration:opening?480:360,easing:'cubic-bezier(.2,.78,.22,1)'});
  }
  function openFolder(index){
    window.history.pushState({...window.history.state,teamFolder:index,teamUser:user.id},'');
    displayFolder(index,null);
  }
  useEffect(()=>{
    function navigate(event){
      const next=event.state?.teamUser===user.id ? event.state.teamFolder : null;
      displayFolder(stages[next]?next:null,opened);
    }
    function escape(event){
      if(event.key==='Escape' && !card && opened!==null)window.history.back();
    }
    window.addEventListener('popstate',navigate);
    window.addEventListener('keydown',escape);
    return ()=>{
      window.removeEventListener('popstate',navigate);
      window.removeEventListener('keydown',escape);
    };
  },[opened,user.id,card,motion]);

  const general=!areas.length;
  const [area,setArea]=useState(areas[0] || 'general');
  const [all,setAll]=useState(false);
  const [section,setSection]=useState('');
  const [day,setDay]=useState(()=>getCashBusinessDate());
  const [start,end]=weekOf(day);
  const [query,setQuery]=useState('');
  const [cards,setCards]=useState([]);

  const [error,setError]=useState(null);
  const [busy,setBusy]=useState(true);
  const [reload,setReload]=useState(0);
  const [notice,setNotice]=useState('');

  const refresh=()=>setReload(v=>v+1);
  useEffect(()=>{
    if(card) return;
    let disposed=false,loading=false;
    async function load(){
      if(loading) return;
      loading=true;
      try {
        const rows=await api.books.list(area,all?'all':start);
        if(!disposed){setCards(rows);setError(null);}
      } catch(e){if(!disposed){setError(e instanceof TypeError?new Error('Sin conexión con la Mesa. Pulsa Actualizar para reintentar.'):e);setCards([]);}}
      finally{loading=false;if(!disposed)setBusy(false);}
    }
    load();
    const timer=setInterval(()=>{if(!document.hidden)load();},30000);
    window.addEventListener('focus',load);
    return ()=>{disposed=true;clearInterval(timer);window.removeEventListener('focus',load);};
  },[area,start,card,reload,all]);
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>setNotice(''),4000);
    return ()=>clearTimeout(timer);
  },[notice]);
  const change=(nextDay,nextArea=area)=>{
    setAll(false);
    if(nextArea===area && weekOf(nextDay)[0]===start){refresh();return;}
    setCards([]);setBusy(true);setNotice('');setDay(nextDay);setArea(nextArea);
  };
  async function save(data){
    const rows=await api.books.advance({...data,day:start,area});
    const next=rows.find(row=>row.id===data.id);
    setCards(rows);
    setNotice('#'+card.code+(next?.stage===card.stage?' · Parcial guardado. Hay unidades pendientes.':' → '+stages[next?.stage]));
    setCard(null);
  }
  const filtered=cards.filter(c=>(!section || c.area===section) && normalize([c.code,c.customer,c.address,...c.lines.map(l=>l.name)].join(' ')).includes(normalize(query.trim())));
  const group=rows=>general?byContract(rows):rows;
  const groups=stages.map((_,i)=>group(filtered.filter(c=>c.stage===i)));
  return <section className={motion?'tb tb-motion':'tb tb-still'} ref={desk}>
    <div className="tb-between tb-wrap">
      <div><small>{general?'SUPERVISIÓN · SOLO LECTURA':'MESA DE TRABAJO'}</small><h1>{general?'Mesa de trabajo':teams[area]}</h1></div>
      <div className="tb-tools">
        <button disabled={all} aria-label="Semana anterior"  onClick={()=>change(offset(start,-7))}>‹</button>
        <strong>{all?'Todas las fechas':shortDate(start)+' — '+shortDate(end)}</strong>
        <button disabled={all} aria-label="Semana siguiente" onClick={()=>change(offset(start,7))}>›</button>
        <button onClick={()=>change(getCashBusinessDate())}>Esta semana</button>
        {general && !all && <button onClick={()=>{setCards([]);setBusy(true);setAll(true);}}>Todas las fechas</button>}
      </div>
    </div>
    <div className="tb-tools">
      {general && <select aria-label="Área" value={section} onChange={e=>setSection(e.target.value)}>
        <option value="">Todas las áreas</option>
        {[...Object.keys(teams),'otros'].map(id=><option key={id} value={id}>{areaName(id)}</option>)}
      </select>}
      {areas.length>1 && <select aria-label="Área" value={area} onChange={e=>change(day,e.target.value)}>{areas.map(id=><option key={id} value={id}>{teams[id]}</option>)}</select>}
      <label className="tb-search"><Search size={17}/><input type="search" aria-label="Buscar" placeholder="Buscar contrato, cliente o producto" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      {!error && <strong>{busy?'Cargando…':plural(opened===null?group(filtered).length:groups[opened].length,'contrato')}</strong>}
      <button type="button" aria-pressed={motion} onClick={()=>{
        localStorage.setItem(motionKey,motion?'off':'on');
        setMotion(!motion);
      }}>{motion?'Desactivar animaciones':'Activar animaciones'}</button>
      <button className="tb-reload"  onClick={refresh}><RefreshCw size={15}/> Actualizar</button>
    </div>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error.status===401?'Tu sesión necesita renovarse. Ingresa desde la pantalla principal para continuar.':error.message}</p>}
    {error?.status===401 && <div className="tb-tools"><button onClick={onSignIn}>Ir al inicio de sesión</button></div>}
    {!error && opened===null && <div className="tb-desk">
      {groups.map((rows,i)=><Folder key={i} index={i} rows={rows} busy={busy}
        buttonRef={node=>{folders.current[i]=node;}} onOpen={()=>openFolder(i)}/>)}
    </div>}
    {!error && opened!==null && <section className="tb-open" style={{'--lane':colors[opened]}}>
      <div className="tb-ribbon">
        <button ref={backButton} onClick={()=>window.history.back()}><ArrowLeft size={18}/> Atrás</button>
        <h2>{stages[opened]}</h2>
        <strong>{busy?'…':groups[opened].length}</strong>
      </div>
      <div className="tb-pages">
        {!groups[opened].length && <p className="tb-empty">{busy?'Cargando…':query?'Sin coincidencias en esta carpeta':'Sin contratos en esta carpeta'}</p>}
        {general ? <Gallery key={JSON.stringify([opened,query,section,start,all])} rows={groups[opened]} onOpen={setCard} revision={reload}/> : groups[opened].map(c=>{
          const i=opened;
          const pickup=i>=2;
          const date=pickup?c.pickup:c.delivery;
          const done=count(c.lines,fields[i]||'collected');
          return <button key={c.id} className="tb-card" onClick={()=>setCard(c)}>
            <span className="tb-between"><b>#{c.code}</b><small>{shortDate(date)} {pickup?c.pickupTime:c.deliveryTime}</small></span>
            <strong>{c.customer}</strong>
            {c.lines.slice(0,3).map(line=><span key={line.key}><b>{line.qty} × </b>{line.name}</span>)}
            {c.lines.length>3 && <small>+ {c.lines.length-3} productos</small>}
            <span className="tb-between tb-foot"><span>{done && i<3?'Parcial '+done+' / ':''}{count(c.lines,'qty')} uds.</span>
              <b>{['Alistar','Entregar','Recoger','Ver detalle'][i]} ›</b></span>
          </button>;
        })}
      </div>
    </section>}
    {card && general && <DocumentView card={card} rows={cards.filter(r=>r.contractId===card.contractId)} onClose={()=>setCard(null)}/>}
    {card && !general && <Record user={user} card={card} onClose={()=>setCard(null)} onSave={save}/>}
  </section>;
}
