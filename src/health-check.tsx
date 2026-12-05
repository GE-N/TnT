import type {HealthCheck, HealthReport, WorkbenchHealth} from '../server/health.js';
import {Sheet} from './sheet.js';

export function requiredMissing(report: HealthReport | WorkbenchHealth) {
  return report.checks.filter(check => !check.recommended && check.status !== 'ok').length;
}

export function firstRunTitle(report: HealthReport | WorkbenchHealth) {
  return report.ready ? 'This Mac is ready' : 'This Mac needs a few things';
}

export function firstRunIntro(report: HealthReport | WorkbenchHealth) {
  if (report.ready) return 'You can run scenarios on the booted simulator, or open the sample project to try the canvas and Ask AI.';
  const count = requiredMissing(report);
  const lead = count === 1 ? 'One item is' : count === 2 ? 'Two items are' : count === 3 ? 'Three items are' : `${count} items are`;
  return `${lead} required before a run. AI is optional until you want Ask AI. You can still open the sample project to explore authoring.`;
}

export function sheetSubtitle(report: HealthReport | WorkbenchHealth) {
  const ai = report.checks.find(check => check.id === 'ai');
  const phrase = ai?.summary ?? (ai?.status === 'ok' ? 'AI configured' : 'AI not configured');
  const missing = requiredMissing(report);
  return missing === 0 ? `Ready to run · ${phrase}` : `${missing} required · ${phrase}`;
}

export function macStatusLabel(report: HealthReport | WorkbenchHealth) {
  const missing = requiredMissing(report);
  return missing === 0 ? 'This Mac · Ready' : `This Mac · ${missing} to fix`;
}

function Glyph({id}: {id: HealthCheck['id']}) {
  const common = {viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true};
  if (id === 'xcode') return <svg {...common}><rect x="3" y="4" width="18" height="14" rx="2"/><path d="M7 9l2 2-2 2M12 13h5"/></svg>;
  if (id === 'maestro') return <svg {...common}><path d="m8 2 1.9 1.9M14.1 3.9 16 2"/><path d="M9 7.1v-1a3 3 0 0 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6Z"/><path d="M12 20v-9M6.5 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M21 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4"/></svg>;
  if (id === 'simulator') return <svg {...common}><rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/></svg>;
  return <svg {...common}><circle cx="7.5" cy="15.5" r="4.2"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/></svg>;
}

function Mark({check}: {check: HealthCheck}) {
  if (check.status === 'ok') {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.2 4.2L19 7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg>;
  }
  return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.2" fill="none" stroke="currentColor" strokeWidth="1.7"/><path d="M12 8v5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/><circle cx="12" cy="16.2" r="0.8" fill="currentColor" stroke="none"/></svg>;
}

function RefreshIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.2-5.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/><path d="M20 4v4h-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/></svg>;
}

function DocumentIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/><path d="M14 3v5h5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/></svg>;
}

export function HealthRows({checks}: {checks: HealthCheck[]}) {
  return <ul className="health-rows">{checks.map(check => {
    const tone = check.status === 'ok' ? 'ok' : check.recommended ? 'optional' : 'missing';
    return <li key={check.id} className={'health-row is-' + tone} data-health-id={check.id} data-health-status={check.status}>
      <span className="health-glyph"><Glyph id={check.id}/></span>
      <span className="health-copy">
        <strong>{check.label}</strong>
        <span>{check.detail}</span>
        {check.status !== 'ok' && check.fix && <span className="health-fix">{check.fix}</span>}
      </span>
      <span className="health-mark" aria-label={check.status === 'ok' ? 'Ready' : 'Needs attention'}><Mark check={check}/></span>
    </li>;
  })}</ul>;
}

export function FirstRunCard({report, busy, onSample, onRefresh, onSkip}: {report: WorkbenchHealth; busy?: boolean; onSample: () => void; onRefresh: () => void; onSkip: () => void}) {
  return <div className="health-stage">
    <section className="health-card" data-testid="health-card" aria-labelledby="health-card-title">
      <p className="health-kicker">First run</p>
      <h2 id="health-card-title">{firstRunTitle(report)}</h2>
      <p className="health-intro">{firstRunIntro(report)}</p>
      <HealthRows checks={report.checks}/>
      <div className="health-actions">
        <button type="button" className="health-action health-action-primary" data-testid="try-sample" disabled={busy} onClick={onSample}><DocumentIcon/>Try the sample project</button>
        <button type="button" className="health-action" data-testid="health-refresh" disabled={busy} onClick={onRefresh}><RefreshIcon/>Refresh</button>
        <button type="button" className="health-action" data-testid="health-skip" disabled={busy} onClick={onSkip}>Skip for now</button>
      </div>
    </section>
  </div>;
}

export function HealthSheet({report, busy, onClose, onRefresh, onSample}: {report: WorkbenchHealth; busy?: boolean; onClose: () => void; onRefresh: () => void; onSample: () => void}) {
  return <Sheet className="health-sheet" testId="health-sheet" side="health" titleId="health-sheet-title" onClose={onClose}>
    <header className="health-sheet-head">
      <div>
        <h2 id="health-sheet-title">Check this Mac</h2>
        <p>{sheetSubtitle(report)}</p>
      </div>
      <button type="button" className="health-sheet-close" aria-label="Close" onClick={onClose}>×</button>
    </header>
    <HealthRows checks={report.checks}/>
    <div className="health-sheet-actions">
      <button type="button" className="health-action" data-testid="health-sheet-refresh" disabled={busy} onClick={onRefresh}><RefreshIcon/>Refresh</button>
      <button type="button" className="health-action" data-testid="health-sheet-sample" disabled={busy} onClick={onSample}><DocumentIcon/>New from sample</button>
    </div>
  </Sheet>;
}
