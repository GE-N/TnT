import { useCallback, useEffect, useRef, useState } from 'react';
import type { Device, LaunchResult } from '../server/runner.js';
import type { WorkbenchHealth } from '../server/health.js';
import { Scenarios } from './scenarios.js';
import { closePanel } from './side-panels.js';
import { AppPicker } from './app-picker.js';
import { simulatorPill } from './simulator-pill.js';

type Status = { ready: boolean; devices: Device[]; token: string; tool: string; node?: string; error?: string };

function isHealthReport(value: unknown): value is WorkbenchHealth {
  if (!value || typeof value !== 'object') return false;
  const report = value as WorkbenchHealth;
  return typeof report.ready === 'boolean' && typeof report.dismissed === 'boolean' && typeof report.workspaceCount === 'number' && Array.isArray(report.checks);
}

export function App() {
  const [status, setStatus] = useState<Status>();
  const [health, setHealth] = useState<WorkbenchHealth | null>(null);
  const [deviceId, setDeviceId] = useState(()=>{try{return localStorage.getItem('tnt-device')??'';}catch{return '';}});
  const [appSelection, setAppSelection] = useState(()=>{try{return JSON.parse(localStorage.getItem('tnt-app')??'null')??{deviceId:'',bundleId:''};}catch{return {deviceId:'',bundleId:''};}});
  const bundleId = appSelection.deviceId === deviceId ? appSelection.bundleId : '';
  const setBundleId = useCallback((bundleId: string) => setAppSelection({ deviceId, bundleId }), [deviceId]);
  useEffect(()=>{try{localStorage.setItem('tnt-device',deviceId);localStorage.setItem('tnt-app',JSON.stringify(appSelection));}catch{}},[deviceId,appSelection]);
  const [pickerReady, setPickerReady] = useState(false);
  const [appChoice, setAppChoice] = useState({ deviceId: '', label: '' });
  const reportAppLabel = useCallback((label: string) => setAppChoice(current => current.deviceId === deviceId && current.label === label ? current : { deviceId, label }), [deviceId]);
  const appLabel = appChoice.deviceId === deviceId ? appChoice.label : '';
  const [busy, setBusy] = useState(false);
  const [scenarioBusy, setScenarioBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<LaunchResult>();
  const [screen, setScreen] = useState('');
  const simulatorPanel = useRef<HTMLDetailsElement>(null);
  useEffect(()=>{
    const workbench=document.querySelector('.workbench');
    const toggle=(event:Event)=>{
      const opened=event.target as HTMLDetailsElement;
      if(!workbench?.contains(opened)||!opened.open||opened.hidden||!opened.matches('.device-toolbar,.workspace-advanced,.report-tools'))return;
      if(opened.matches('.device-toolbar,.workspace-advanced'))closePanel('results');
      workbench.querySelectorAll<HTMLDetailsElement>('.device-toolbar,.workspace-advanced,.report-tools').forEach(panel=>{if(panel!==opened&&!panel.hidden)panel.open=false;});
    };
    document.addEventListener('toggle',toggle,true);
    return()=>document.removeEventListener('toggle',toggle,true);
  },[]);

  async function refreshHealth(sessionToken = status?.token) {
    if (!sessionToken) return;
    try {
      const response = await fetch('/api/health', {headers: {'X-TnT-Token': sessionToken}});
      if (!response.ok) return;
      const body: unknown = await response.json();
      if (isHealthReport(body)) setHealth(body);
    } catch { /* Keep the last report. A failed refresh is not a missing tool. */ }
  }
  async function dismissHealth() {
    setHealth(current => current ? {...current, dismissed: true} : current);
    const sessionToken = status?.token;
    if (!sessionToken) return;
    try {
      await fetch('/api/health/dismiss', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-TnT-Token': sessionToken}, body: '{}'});
    } catch { /* The card is hidden. The next successful refresh restores the stored flag. */ }
  }
  async function refresh() {
    setError('');
    try {
      const response = await fetch('/api/status');
      if (!response.ok) throw new Error('The local runner is unavailable. Check the terminal and refresh.');
      const next: Status = await response.json();
      setStatus(next);
      setDeviceId(current => next.devices.some(device => device.id === current) ? current : next.devices[0]?.id ?? '');
      if (next.token) void refreshHealth(next.token);
    } catch (error) { setStatus(undefined); setError(describe(error)); }
  }
  useEffect(() => { void refresh(); }, []);
  useEffect(() => {
    if (!result?.screenshot || !status?.token) { setScreen(''); return; }
    let active = true;
    let objectUrl: string | undefined;
    fetch(result.screenshot, { headers: { 'X-TnT-Token': status.token } })
      .then(response => { if (!response.ok) throw new Error('The captured screen could not be loaded.'); return response.blob(); })
      .then(blob => { if (active) { objectUrl = URL.createObjectURL(blob); setScreen(objectUrl); } })
      .catch(error => { if (active) setError(describe(error)); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [result?.screenshot, status?.token]);

  async function request(path: string, body: unknown) {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-TnT-Token': status?.token ?? '' }, body: JSON.stringify(body) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? 'Runner request failed.');
    return data as LaunchResult;
  }
  async function launch(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setError(''); setResult(undefined); setScreen('');
    try { const next = await request('/api/launches', { deviceId, bundleId: bundleId.trim() }); setResult(next); }
    catch (error) { setError(describe(error)); }
    finally { setBusy(false); }
  }
  async function confirm() {
    if (!result) return;
    setBusy(true); setError('');
    try { setResult(await request('/api/launches/' + result.id + '/confirm', {})); }
    catch (error) { setError(describe(error)); }
    finally { setBusy(false); }
  }
  const ready = status?.ready && deviceId;
  const devNoRunner = import.meta.env?.DEV === true && new URLSearchParams(window.location.search).has('no-runner');
  const healthSimulator = health?.checks.find(check => check.id === 'simulator');
  const pill = simulatorPill({reported: !!status || !!error, devices: status?.devices ?? [], deviceId, appLabel, healthSimulator});

  return <div className="workbench">
    <header className="topbar" hidden><a className="brand" href="/">tnt<span className="brand-dot">.</span></a><span className="product">MOBILE TEST WORKBENCH</span><span className={'connection ' + (status?.ready ? 'connected' : '')}><i />{status?.ready ? 'Local runner connected' : status ? 'Runner needs attention' : 'Connecting to runner'}</span></header>
    <main>
      <details className="device-toolbar" ref={simulatorPanel}><summary className="simulator-state" title={pill.label} data-simulator-state={pill.state}><i className={pill.dot ? `simulator-state-dot ${pill.dot}` : 'simulator-state-dot'} aria-hidden="true" /><span role="status">{pill.label}</span></summary><div className="simulator-popover"><button type="button" className="simulator-close" aria-label="Close" onClick={()=>{ if(simulatorPanel.current) simulatorPanel.current.open=false; }}><CloseIcon /></button><div className="workspace-device-controls">
        <div className="simulator-device-row"><label htmlFor="device">Simulator</label><span className="simulator-select"><select id="device" value={deviceId} disabled={busy||scenarioBusy} onChange={event=>setDeviceId(event.target.value)}><option value="">Design offline</option>{status?.devices.map(device=><option key={device.id} value={device.id}>{device.name}</option>)}</select></span><button type="button" className="simulator-icon-button" aria-label="Refresh devices" disabled={busy||scenarioBusy} onClick={()=>void refresh()}><ReloadIcon /></button></div>
        <AppPicker key={deviceId+status?.token} deviceId={deviceId} token={status?.token??''} value={bundleId} onChange={setBundleId} onReady={setPickerReady} onAppLabel={reportAppLabel} disabled={busy||scenarioBusy}/>
      </div>{(error||status?.error)&&<div className="notice error" role="alert">{error||status?.error}</div>}<details className="launch-tools"><summary>Advanced launch tools</summary><form onSubmit={launch}><button className="confirm" disabled={!ready||!pickerReady||busy||scenarioBusy}>Launch app</button></form>{result&&<><p>{result.bundleId} · {result.status}</p>{result.status==='awaiting-confirmation'&&<button onClick={()=>void confirm()} disabled={busy||!screen}>I can see the app</button>}<pre>{result.log}</pre></>}</details></div></details>
      <Scenarios token={devNoRunner?'':status?.token??''} deviceId={deviceId} bundleId={bundleId} launchBusy={busy} onRunning={setScenarioBusy} recoverSession simulatorConnected={!!ready} health={health} onHealthRefresh={() => void refreshHealth()} onDismissHealth={() => void dismissHealth()}/>

      <footer hidden><span>iOS first · Local execution</span><span>Pick reviewed steps from the simulator · Isolated mock scenarios and reusable assertions.</span></footer>
    </main>
  </div>;
}

function describe(error: unknown) { return error instanceof Error ? error.message : 'An unexpected error occurred.'; }

function ReloadIcon() {
  return <svg className="simulator-glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.2 8a5.2 5.2 0 1 1-1.5-3.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/><path d="M13.5 2.2V5h-2.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>;
}

function CloseIcon() {
  return <svg className="simulator-glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg>;
}
