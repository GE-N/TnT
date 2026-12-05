import { runnerClient } from './runner-client.js';
import { useEffect, useRef, useState } from 'react';
import { parseDocument } from 'yaml';
import type { Capture, Candidate, StepDraft } from '../server/picker.js';
import type { ElementSelector } from './bind-targets.js';

type Preview = { canSave: boolean; matches: Candidate[]; maestroMatches: Candidate[]; stepsYaml: string; note: string };
export type PickerBindStep = { number: number; description: string; command: StepDraft['command']; onBind: (selector: ElementSelector) => void; onCancel: () => void };
export function Picker({ token, deviceId, yaml, disabled, onBusy, onSave, onExecute, onCheckSelector, bindStep }: {
  onCheckSelector?:(selector:string)=>void;token: string; deviceId: string; yaml: string; disabled: boolean; onBusy(busy: boolean): void;
  onSave(yaml: string): Promise<void>; onExecute(flowYaml: string, captureId: string, reviewId: string): Promise<void>;
  bindStep?: PickerBindStep;
}) {
  const [capture, setCapture] = useState<Capture>();
  const [screen, setScreen] = useState('');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selected, setSelected] = useState<Candidate>();
  const [selector, setSelector] = useState('');
  const [clickPoint, setClickPoint] = useState<[number, number]>();
  const [command, setCommand] = useState<StepDraft['command']>(bindStep?.command ?? (onCheckSelector?'visible':'tap'));
  const [inputText, setInputText] = useState('');
  const [fallback, setFallback] = useState<StepDraft['fallback']>();
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const sequence = useRef(0);
  useEffect(() => { onBusy(busy); }, [busy, onBusy]);
  useEffect(() => () => onBusy(false), [onBusy]);
  useEffect(() => { sequence.current++; setCapture(undefined); setScreen(''); setCandidates([]); setSelected(undefined); setPreview(undefined); }, [deviceId, token]);
  useEffect(() => {
    if (!capture) return;
    const timer = setTimeout(() => { sequence.current++; setCapture(undefined); setCandidates([]); setSelected(undefined); setPreview(undefined); setScreen(''); setError('Capture expired. Refresh the screen and review again.'); }, Math.max(0, Date.parse(capture.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [capture?.id]);
  useEffect(() => () => { if (screen) URL.revokeObjectURL(screen); }, [screen]);
  const api = runnerClient(token);
  async function refresh() {
    const current = ++sequence.current;
    setBusy(true); setError(''); setNotice(''); setCapture(undefined); setScreen(''); setSelected(undefined); setCandidates([]); setPreview(undefined);
    try {
      const next: Capture = await api('/api/picker/captures', { deviceId });
      const response = await fetch('/api/picker/captures/' + next.id + '/screen', { headers: { 'X-TnT-Token': token } });
      if (!response.ok) throw new Error('Captured screenshot unavailable. Refresh again.');
      const blob = await response.blob();
      if (current === sequence.current) { setCapture(next); setScreen(URL.createObjectURL(blob)); }
    } catch (error) { if (current === sequence.current) setError(describe(error)); }
    finally { setBusy(false); }
  }
  async function pick(event: React.MouseEvent<HTMLImageElement>) {
    if (!capture || busy || disabled) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const current = ++sequence.current;
    setClickPoint([(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height]);
    setSelected(undefined); setPreview(undefined); setError(''); setNotice('');
    try { const found = await api('/api/picker/candidates', { captureId: capture.id, x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height }); if (current === sequence.current) setCandidates(found); }
    catch (error) { if (current === sequence.current) setError(describe(error)); }
  }
  function choose(candidate: Candidate) {
    sequence.current++; setSelected(candidate); setPreview(undefined); setFallback(undefined); setSelector(candidate.text ? 'text: ' + JSON.stringify(candidate.text) : ''); setNotice(''); setError('');
  }
  function edit(value: string) { sequence.current++; setSelector(value); setPreview(undefined); }
  const draft = { captureId: capture?.id ?? '', candidateId: selected?.id ?? '', command, selector, inputText, fallback };
  async function review() {
    const current = ++sequence.current;
    setBusy(true); setError('');
    try { const result = await api('/api/picker/preview', draft); if (current === sequence.current) setPreview(result); }
    catch (error) { if (current === sequence.current) setError(describe(error)); }
    finally { setBusy(false); }
  }
  async function finish(action: 'save' | 'run' | 'test') {
    if (!capture) return;
    const current = ++sequence.current;
    setBusy(true); setError(''); setNotice('');
    try {
      const step = await api('/api/picker/step', { ...draft, command: action === 'test' ? 'visible' : command, yaml, deviceId });
      if (current !== sequence.current) return;
      if (action !== 'test') { await onSave(step.yaml); setNotice('Reviewed step saved to the workspace.'); }
      if (action !== 'save') { await onExecute(step.flowYaml, capture.id, step.reviewId); setCapture(undefined); setCandidates([]); setScreen(''); setSelected(undefined); setPreview(undefined); }
    } catch (error) { if (current === sequence.current) setError(describe(error)); }
    finally { setBusy(false); }
  }
  const blocked = busy || disabled;
  const plain = plainSelector(selector);
  useEffect(() => {
    if (!bindStep || !deviceId || !token) return;
    void refresh();
  }, [bindStep?.number, deviceId, token]);
  useEffect(() => {
    if (!bindStep || !selected || !capture || !selector.trim()) return;
    void review();
  }, [bindStep?.number, selected?.id, selector, capture?.id]);
  return <section className={bindStep ? 'picker picker-bind' : 'picker'} aria-labelledby="picker-heading">
    <div className="label-row"><div><h3 id="picker-heading">{bindStep ? 'Choose from the simulator' : 'Pick from the simulator'}</h3><p className="field-hint">{bindStep ? (capture ? `${capture.deviceName} · captured ${new Date(capture.capturedAt).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'})} · expires in 2 minutes` : 'The current simulator screen is captured here. Click an element, then bind it to this step.') : 'Refresh, click the screen, and explicitly choose a hierarchy candidate.'}</p></div>{!bindStep && <button className="confirm" onClick={() => void refresh()} disabled={blocked || !deviceId || !token}>{busy ? 'Inspecting…' : 'Refresh screen'}</button>}</div>
    <div className="picker-grid"><div>
      {screen && capture ? <><div className="picker-screen"><img src={screen} alt="Live simulator capture — click to inspect candidates" onClick={event => void pick(event)} />{selected && <div className="pick-highlight" style={{ left: selected.bounds.x / capture.width * 100 + '%', top: selected.bounds.y / capture.height * 100 + '%', width: selected.bounds.width / capture.width * 100 + '%', height: selected.bounds.height / capture.height * 100 + '%' }} />}</div><p className="field-hint">{capture.deviceName} · {capture.width} × {capture.height}<br />Captured {new Date(capture.capturedAt).toLocaleTimeString()}; expires after two minutes. Refresh after UI changes.</p></> : <p className="field-hint">A fresh screenshot and hierarchy will appear here. Unlabeled/custom controls may need a targeted identifier or a deliberate coordinate fallback.</p>}
    </div><div>
      {candidates.length > 0 && <fieldset disabled={blocked}><legend>Element candidates ({candidates.length})</legend><div className="candidate-list">{candidates.map(candidate => <label key={candidate.id}><input type="radio" name="picked-element" checked={selected?.id === candidate.id} onChange={() => choose(candidate)} /><span>{candidate.text || 'Unlabeled element'}<small>{candidate.id} · parent {candidate.parentId ?? 'none'}{candidate.identifier && ' · id ' + candidate.identifier}</small></span></label>)}</div></fieldset>}
      {selected && <fieldset disabled={blocked} className="selector-form"><legend>{bindStep ? 'Selected element' : 'Review selected element'}</legend>
        {bindStep && <p className="bind-selected-line"><span className="bind-status is-bound"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12.5 9.2 17 19 7"/></svg> {selected.text || 'Unlabeled element'}</span><span>text</span></p>}
        {!bindStep && <><label htmlFor="picked-command">Command</label><select id="picked-command" value={command} onChange={event => { sequence.current++; setCommand(event.target.value as StepDraft['command']); setPreview(undefined); }}><option value="tap">Tap</option><option value="input">Input text (tap, then type)</option><option value="visible">Assert visible</option><option value="not-visible">Assert not visible</option></select></>}
        {command === 'input' && !bindStep && <><label htmlFor="picked-input">Non-secret input text</label><input id="picked-input" value={inputText} onChange={event => { sequence.current++; setInputText(event.target.value); setPreview(undefined); }} maxLength={4000} /></>}
        {!bindStep && <div className="scenario-actions"><button className="text-button" onClick={() => { setFallback('identifier'); edit(selected.identifier ? 'id: ' + JSON.stringify(selected.identifier) : selector); setNotice('Identifier targeting enabled. Use an inspected identifier on the target or in a constraint.'); }}>{selected.identifier ? 'Choose targeted identifier' : 'Permit identifier constraint'}</button><button className="text-button" onClick={() => { if (!capture) return; setFallback('coordinates'); edit('point: "' + ((clickPoint?.[0] ?? (selected.bounds.x + selected.bounds.width / 2) / capture.width) * 100).toFixed(2) + '%, ' + ((clickPoint?.[1] ?? (selected.bounds.y + selected.bounds.height / 2) / capture.height) * 100).toFixed(2) + '%"'); }}>Choose coordinate fallback</button></div>}
        <label htmlFor="picked-selector">Selector</label><textarea id="picked-selector" value={selector} onChange={event => edit(event.target.value)} spellCheck={false} maxLength={4000} />
        {!bindStep && <p className="field-hint">Supported: text, id, index (0-based), enabled, childOf, containsChild, above, below, leftOf, rightOf. Labels are literal and escaped in executable YAML. Index follows Maestro screen order (top to bottom, then left to right); use Test selector to verify the real match. Unlabeled controls have no text selector. Coordinates support tap/input only and depend on layout.</p>}
        {!bindStep && <button className="confirm" onClick={() => void review()}>Preview selector</button>}
        {preview && <><p className="field-hint">{bindStep ? <>Unique match · {preview.matches.length} element{preview.matches.length === 1 ? '' : 's'}</> : <>{preview.note} Matches: {preview.matches.map(match => match.id).join(', ') || 'none'}<br />Maestro eligible candidates (index order): {preview.maestroMatches.map((match, index) => `${index}: ${match.id}`).join(', ') || 'none'}</>}</p>{!bindStep && <pre>{preview.stepsYaml}</pre>}{bindStep && <p className="bind-compare">Compared with the AI description<br />{bindStep.description}</p>}<div className="scenario-actions">{bindStep ? <><button type="button" className="bind-commit" disabled={!preview.canSave || blocked || !plain} onClick={() => { if (plain) bindStep.onBind(plain); }}><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12.5 9.2 17 19 7"/></svg> Bind to step {bindStep.number}</button><button type="button" className="bind-cancel" onClick={bindStep.onCancel}><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6 6 18"/></svg> Cancel</button></> : onCheckSelector?<button className="confirm" disabled={!preview.canSave||blocked} onClick={()=>onCheckSelector(selector)}>Use selector for check</button>:<><button className="confirm" disabled={!preview.canSave || fallback === 'coordinates'} onClick={() => void finish('test')}>Test selector</button><button className="confirm" disabled={!preview.canSave} onClick={() => void finish('save')}>Save step</button><button className="primary" disabled={!preview.canSave} onClick={() => void finish('run')}>Save &amp; run step</button></>}</div></>}
      </fieldset>}
    </div></div>
    {bindStep && <button type="button" className="bind-refresh" onClick={() => void refresh()} disabled={blocked || !deviceId || !token}><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M20 12a8 8 0 1 1-2.2-5.5"/><path d="M20 4v5h-5"/></svg> {busy ? 'Inspecting…' : 'Refresh screen'}</button>}
    {error && <div className="notice error" role="alert">{error}</div>}{notice && <div className="notice" role="status">{notice}</div>}
  </section>;
}
function plainSelector(value: string): ElementSelector | undefined {
  const doc = parseDocument(value);
  if (doc.errors.length) return;
  const parsed = doc.toJS();
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
  const keys = Object.keys(parsed);
  if (keys.length !== 1 || (keys[0] !== 'text' && keys[0] !== 'id')) return;
  const literal = (parsed as {text?: unknown; id?: unknown})[keys[0] as 'text' | 'id'];
  if (typeof literal !== 'string' || !literal.trim()) return;
  return {target: keys[0] as 'text' | 'id', match: 'exact', value: literal};
}
function describe(error: unknown) { return error instanceof Error ? error.message : 'Picker operation failed.'; }
