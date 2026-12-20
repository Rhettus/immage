// SPDX-License-Identifier: GPL-3.0-or-later
// Cooperative cancellation and final reporting for the single GUI runner.
let untilSignal = null;
export const setUntilAbortSignal = signal => { untilSignal = signal ?? null; };
export const getUntilAbortSignal = () => untilSignal;

export function createRunAbort() {
  const controller = new AbortController();
  let error = null;
  const abort = cause => {
    if (error) return error;
    error = cause instanceof Error ? cause : Error(String(cause));
    controller.abort(error);
    return error;
  };
  const race = promise => new Promise((resolve, reject) => {
    if (error) { reject(error); return; }
    const aborted = () => { cleanup(); reject(error); };
    const cleanup = () => controller.signal.removeEventListener('abort', aborted);
    controller.signal.addEventListener('abort', aborted, { once: true });
    promise.then(
      value => { cleanup(); resolve(value); },
      cause => { cleanup(); reject(cause); },
    );
  });
  return { signal: controller.signal, get error() { return error; }, abort, race };
}

export function failRunningCase(report, error, journal) {
  const c = report.cases.find(c => !c.finished);
  if (!c) return null;
  const failure = error ?? Error('GUI run ended while a case was still running.');
  c.status = failure.name === 'Blocked' ? 'blocked' : 'failure';
  c.error = failure.stack ?? failure.message ?? String(failure);
  c.finished = new Date().toISOString();
  journal?.event('case-finished', { name: c.name, status: c.status });
  journal?.checkpoint(report);
  return c;
}
