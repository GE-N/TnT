import {useEffect, useId, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {ClassifiedTarget} from '../server/authoring/resolve-targets.js';
import type {Capture} from '../server/picker.js';
import type {ElementSelector, FlowElementStep} from './bind-targets.js';
import {Picker} from './picker.js';
import {runnerClient} from './runner-client.js';

export type BindUpdate = {visitId: string; testId: string; selector: ElementSelector};
type Report = {deviceName: string; capturedAt: string; expiresAt: string; results: ClassifiedTarget[]};
type RunTone = 'running' | 'passed' | 'failed' | 'not-run';

export function BindPanel({flowName, steps, token, deviceId, yaml, runLocked, runTone, onBind, onBusy, onClose}: {
  flowName: string;
  steps: FlowElementStep[];
  token: string;
  deviceId: string;
  yaml: string;
  runLocked: boolean;
  runTone?: (visitId: string, testId: string) => RunTone | undefined;
  onBind: (updates: BindUpdate[]) => void;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const stepsRef = useRef(steps);
  const bindRef = useRef(onBind);
  const busyRef = useRef(onBusy);
  stepsRef.current = steps;
  bindRef.current = onBind;
  busyRef.current = onBusy;
  const started = useRef(false);
  const [report, setReport] = useState<Report>();
  const [applied, setApplied] = useState<Record<string, string>>({});
  const [choosing, setChoosing] = useState<string>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { dialog.current?.focus(); }, []);
  useEffect(() => {
    if (runLocked || started.current || !deviceId || !token) return;
    started.current = true;
    const api = runnerClient(token);
    let cancelled = false;
    setWorking(true);
    busyRef.current(true);
    void (async () => {
      try {
        const capture: Capture = await api('/api/picker/captures', {deviceId});
        if (cancelled) return;
        const targets = stepsRef.current.filter(step => step.unresolved && step.pendingTarget).map(step => ({key: step.id, label: step.pendingTarget}));
        const resolved: Report = await api('/api/picker/resolve', {captureId: capture.id, targets});
        if (cancelled) return;
        setReport(resolved);
        const updates: BindUpdate[] = [];
        for (const result of resolved.results) {
          if (result.status !== 'bound' || !result.selector) continue;
          const step = stepsRef.current.find(item => item.id === result.key);
          if (!step?.unresolved) continue;
          updates.push({visitId: step.visitId, testId: step.id, selector: result.selector});
        }
        if (updates.length && !cancelled) {
          bindRef.current(updates);
          setApplied(Object.fromEntries(updates.map(item => [item.testId, item.selector.value])));
        }
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : 'Could not read the simulator screen.');
      } finally {
        if (!cancelled) { setWorking(false); busyRef.current(false); }
      }
    })();
    return () => { cancelled = true; busyRef.current(false); };
  }, [deviceId, runLocked, token]);
  const unresolved = steps.filter(step => step.unresolved && !applied[step.id]).length;
  const chosen = steps.find(step => step.id === choosing);
  const chosenResult = report?.results.find(result => result.key === choosing);
  function apply(step: FlowElementStep, selector: ElementSelector) {
    if (runLocked || !selector.value.trim()) return;
    onBind([{visitId: step.visitId, testId: step.id, selector}]);
    setApplied(current => ({...current, [step.id]: selector.value}));
    setChoosing(undefined);
  }
  function undo(step: FlowElementStep) {
    if (runLocked) return;
    onBind([{visitId: step.visitId, testId: step.id, selector: {target: 'text', match: 'exact', value: ''}}]);
    setApplied(current => { const next = {...current}; delete next[step.id]; return next; });
  }
  function rowKind(step: FlowElementStep): 'passed' | 'failed' | 'running' | 'bound' | 'resolved' | 'locked' | 'unresolved' {
    const tone = runTone?.(step.visitId, step.id);
    if (tone === 'passed' || tone === 'failed' || tone === 'running') return tone;
    if (applied[step.id]) return 'bound';
    if (!step.unresolved) return 'resolved';
    if (runLocked) return 'locked';
    return 'unresolved';
  }
  return createPortal(<div className="bind-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !working) onClose(); }}>
    <div ref={dialog} className="bind-panel" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={event => { if (event.key === 'Escape' && !working) { event.preventDefault(); onClose(); } }}>
      <section className="bind-flow" aria-label={flowName}>
        <header className="bind-flow-head">
          <div>
            <h2 id={titleId}>{flowName}</h2>
            <p>{runLocked ? 'Running · editing is locked' : unresolved ? `AI-created flow · ${unresolved} step${unresolved === 1 ? '' : 's'} still need an element` : 'AI-created flow · every element on this screen is bound'}</p>
          </div>
          <button type="button" className="bind-close" onClick={onClose} disabled={working}>Close</button>
        </header>
        <ol className="bind-steps">
          {steps.map(step => {
            const kind = rowKind(step);
            const shown = applied[step.id] || (!step.unresolved ? step.value : step.pendingTarget || 'element needed');
            const quoted = !step.unresolved || applied[step.id];
            return <li key={step.id} className={choosing === step.id ? 'is-selected' : undefined} data-status={kind}>
              <button type="button" className="bind-step" disabled={runLocked || kind === 'resolved' || kind === 'passed'} onClick={() => setChoosing(step.id)}>
                <span className="bind-number">{step.number}</span>
                <span className="bind-step-label">{step.command} · {quoted ? `“${shown}”` : shown}</span>
                <Status kind={kind}/>
              </button>
            </li>;
          })}
        </ol>
        {chosen && <div className="bind-choose">
          <h3>Step {chosen.number} — choose element</h3>
          <p>{chosen.pendingTarget ? <>AI described it as “{chosen.pendingTarget}”</> : 'This step has no description yet. Choose the element on the screen.'}</p>
          <OptionList result={chosenResult} runLocked={runLocked} onUse={selector => apply(chosen, selector)}/>
          <button type="button" className="bind-screen-link" disabled={runLocked} onClick={() => setChoosing(chosen.id)}><ClockIcon/> Choose from screen</button>
        </div>}
        {runLocked && <p className="bind-lock" role="status"><LockIcon/> While a run is active, elements cannot be bound. Wait until it finishes.</p>}
      </section>
      <section className="bind-side" aria-label={choosing ? 'Choose from the simulator' : 'Auto-bind results'}>
        {working && <p className="bind-wait" role="status">Reading the current simulator screen…</p>}
        {error && <p className="notice error" role="alert">{error}</p>}
        {!working && chosen && <Picker token={token} deviceId={deviceId} yaml={yaml} disabled={runLocked || !deviceId} onBusy={onBusy} onSave={async () => {}} onExecute={async () => {}} bindStep={{
          number: chosen.number,
          description: chosen.pendingTarget || 'this step',
          command: chosen.command === 'Check visible' ? 'visible' : chosen.command === 'Check absent' ? 'not-visible' : 'tap',
          onBind: selector => apply(chosen, selector),
          onCancel: () => setChoosing(undefined),
        }}/>}
        {!working && !chosen && <Results report={report} steps={steps} applied={applied} runLocked={runLocked} onUndo={undo} onChoose={id => setChoosing(id)}/>}
      </section>
    </div>
  </div>, document.body);
}

function OptionList({result, runLocked, onUse}: {result?: ClassifiedTarget; runLocked: boolean; onUse: (selector: ElementSelector) => void}) {
  const options = result ? (result.status === 'ambiguous' ? result.candidates : result.suggestions) : [];
  if (!options.length) return null;
  return <ul className="bind-options">{options.map(option => <li key={option.id}>
    <span className="bind-option-mark" aria-hidden="true"><DiamondIcon/></span>
    <span><strong>{option.text || 'Unlabeled element'}</strong><small>text</small></span>
    <span className="bind-quality">{qualityLabel(option.quality)}</span>
    <button type="button" disabled={runLocked || !option.unique} title={option.unique ? undefined : 'Several elements share this text. Choose one on the screen with its own label, or type an element id on the step.'} onClick={() => onUse(option.selector)}>Use this</button>
  </li>)}</ul>;
}

function Results({report, steps, applied, runLocked, onUndo, onChoose}: {
  report?: Report;
  steps: FlowElementStep[];
  applied: Record<string, string>;
  runLocked: boolean;
  onUndo: (step: FlowElementStep) => void;
  onChoose: (id: string) => void;
}) {
  if (!report) return <p className="bind-wait">{runLocked ? 'Resolve from the simulator stays off until the run finishes.' : 'The current screen has not been read yet.'}</p>;
  return <div className="bind-results">
    <header>
      <h2>Auto-bind results</h2>
      <p>After the flow was created · compared with the latest hierarchy · only a single exact or normalized match is bound. {report.deviceName} · captured {formatTime(report.capturedAt)} · {expiry(report.expiresAt)}</p>
    </header>
    <ul>{report.results.map(result => {
      const step = steps.find(item => item.id === result.key);
      if (!step) return null;
      const boundNow = applied[step.id];
      return <li key={result.key} data-status={boundNow ? 'bound' : result.status}>
        <span className="bind-result-icon" aria-hidden="true">{boundNow || result.status === 'bound' ? <CheckIcon/> : <WarnIcon/>}</span>
        <span>
          <strong>Step {step.number} · “{boundNow || result.label}”</strong>
          <small>{boundNow ? 'Bound from this screen · one clear element' : resultCopy(result)}</small>
        </span>
        {boundNow ? <button type="button" disabled={runLocked} onClick={() => onUndo(step)}>Undo bind</button> : <button type="button" disabled={runLocked} onClick={() => onChoose(step.id)}><ClockIcon/> Choose yourself</button>}
      </li>;
    })}</ul>
  </div>;
}

function resultCopy(result: ClassifiedTarget) {
  if (result.status === 'ambiguous') return 'Several elements match — choose it yourself.';
  if (result.status === 'bound') return 'Bound automatically · one clear element.';
  return 'Not on this screen (it may be on the next screen).';
}

function qualityLabel(quality: ClassifiedTarget['suggestions'][number]['quality']) {
  if (quality === 'exact') return 'Exact match';
  if (quality === 'normalized') return 'Normalized match';
  if (quality === 'partial') return 'Close match';
  return 'Weak match';
}

function formatTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
}

function expiry(value: string) {
  const remaining = Date.parse(value) - Date.now();
  if (!Number.isFinite(remaining)) return 'expires after two minutes';
  if (remaining <= 0) return 'expired';
  const minutes = Math.max(1, Math.round(remaining / 60_000));
  return `expires in ${minutes} minute${minutes === 1 ? '' : 's'}`;
}

function Status({kind}: {kind: string}) {
  const label = kind === 'resolved' || kind === 'bound' || kind === 'passed' ? kind : kind === 'locked' ? 'locked' : kind === 'failed' ? 'failed' : kind === 'running' ? 'running' : 'unresolved';
  return <span className={'bind-status is-' + kind}>{kind === 'locked' ? <LockIcon/> : kind === 'unresolved' || kind === 'failed' ? <WarnIcon/> : <CheckIcon/>} {label}</span>;
}

function CheckIcon() { return <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12.5 9.2 17 19 7"/></svg>; }
function WarnIcon() { return <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M12 4 3 19h18L12 4z"/><path d="M12 10v4M12 16.5v.5"/></svg>; }
function LockIcon() { return <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="6" y="11" width="12" height="8" rx="1.5"/><path d="M8.5 11V8.5a3.5 3.5 0 0 1 7 0V11"/></svg>; }
function ClockIcon() { return <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="8"/><path d="M12 8v4.5l3 2"/></svg>; }
function DiamondIcon() { return <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="m12 3 3 6 6 .5-4.5 4.2L18 20l-6-3.2L6 20l1.5-6.3L3 9.5 9 9z"/></svg>; }
