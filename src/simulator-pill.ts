export type SimulatorDevice = {id: string; name: string};

export type SimulatorPillState = 'checking' | 'none' | 'booted' | 'ready';

export type SimulatorPill = {
  state: SimulatorPillState;
  label: string;
  /** Extra class on the existing dot. Empty leaves the hollow dot. */
  dot: '' | 'booted' | 'connected';
};

/**
 * Corner pill.
 *
 * Booted devices come from GET /api/status. That list is runner.devices(),
 * the same probe the health check's simulator row uses. The pill does not
 * wait on GET /api/health, which also checks Xcode, Maestro, and the AI provider.
 */
export function simulatorPill(input: {
  /** True once /api/status has settled, including a failed request. */
  reported: boolean;
  devices: SimulatorDevice[];
  deviceId: string;
  appLabel: string;
  /** Simulator row from a health report already on screen. Not required for the first paint. */
  healthSimulator?: {status: string; detail: string};
}): SimulatorPill {
  if (!input.reported) return {state: 'checking', label: 'Checking simulator…', dot: ''};
  const devices = input.devices.filter(device => device.id);
  const selected = devices.find(device => device.id === input.deviceId);
  const app = input.appLabel.trim();
  if (selected && app) {
    return {state: 'ready', label: `${deviceName(selected)} connected for ${app}`, dot: 'connected'};
  }
  if (devices.length) return booted(devices, selected);
  if (input.healthSimulator?.status === 'ok') return {state: 'booted', label: bootedFromHealth(input.healthSimulator.detail), dot: 'booted'};
  return {state: 'none', label: 'No booted simulator', dot: ''};
}

function booted(devices: SimulatorDevice[], selected: SimulatorDevice | undefined): SimulatorPill {
  const names = devices.map(device => device.name.trim()).filter(Boolean);
  const focus = selected ? deviceName(selected) : (names[0] || 'Simulator');
  const others = !selected && names.length > 1 ? ` and ${names.length - 1} more` : '';
  return {state: 'booted', label: `${focus}${others} booted · No app selected`, dot: 'booted'};
}

/** Health says `iPhone 16 · Booted` or `iPhone 16 and 1 more · Booted`. */
function bootedFromHealth(detail: string) {
  const name = /^(.*) · Booted$/.exec(detail.trim())?.[1]?.trim();
  return name ? `${name} booted · No app selected` : 'Simulator booted · No app selected';
}

function deviceName(device: SimulatorDevice) {
  return device.name.trim() || 'Simulator';
}
