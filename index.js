/**
 * Host half of DSH Stay Awake.
 *
 * Holds one `systemd-inhibit` process for as long as at least one DSH agent is
 * running, and serves a read-only JSON status route for the Client half. All
 * registrations are owned by this plugin's effect so unloading releases the
 * inhibitor and removes the route.
 */
import { spawn } from 'node:child_process';

const DEFAULTS = {
  what: 'sleep:idle',
  releaseDelayMs: 1500,
  statusPath: '/__dsh_stay_awake/status',
};

export const inject = ['agents', 'webServer'];

/**
 * Minimal Standard Schema used by the Loader to validate this row's config.
 * It supplies defaults and clamps values instead of rejecting a patch typo.
 */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-stay-awake',
    validate(raw) {
      const value = raw && typeof raw === 'object' ? raw : {};
      const what = typeof value.what === 'string' && /^[a-z:]+$/.test(value.what)
        ? value.what
        : DEFAULTS.what;
      const releaseDelayMs = Number.isFinite(value.releaseDelayMs)
        ? Math.max(0, Math.min(60000, Math.trunc(value.releaseDelayMs)))
        : DEFAULTS.releaseDelayMs;
      const statusPath = typeof value.statusPath === 'string' && value.statusPath.startsWith('/')
        ? value.statusPath
        : DEFAULTS.statusPath;
      return { value: { what, releaseDelayMs, statusPath } };
    },
  },
  simplify: (config) => config,
};

export function apply(ctx, config) {
  const options = { ...DEFAULTS, ...(config ?? {}) };
  const log = (level, message) => {
    const logger = ctx.logger;
    if (logger && typeof logger[level] === 'function') logger[level](`stay-awake: ${message}`);
    else if (level === 'warn' || level === 'error') console[level](`stay-awake: ${message}`);
  };

  /** Session ids currently reported as running. */
  const running = new Set();
  /** Seed from live agents in case the plugin mounts after sessions started. */
  try {
    for (const agent of ctx.agents.list()) {
      if (agent.status === 'running') running.add(agent.id);
    }
  } catch (error) {
    log('warn', `could not seed running agents: ${String(error)}`);
  }

  let child = null;
  let unavailable = false;
  let releaseTimer = null;
  let retryTimer = null;
  let disposed = false;

  function clearReleaseTimer() {
    if (releaseTimer !== null) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
  }

  function stopInhibitor() {
    clearReleaseTimer();
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    const current = child;
    child = null;
    if (current === null) return;
    // systemd-inhibit execs its child, so one process holds the lock; SIGTERM
    // releases it. `detached` gives it its own process group as a fallback.
    try { current.kill('SIGTERM'); } catch { /* already gone */ }
  }

  function startInhibitor() {
    if (disposed || child !== null) return;
    let spawned;
    try {
      spawned = spawn('systemd-inhibit', [
        `--what=${options.what}`,
        '--who=dsh-stay-awake',
        '--why=A DSH agent is running',
        '--mode=block',
        // `tail -f /dev/null` keeps the inhibitor alive without doing work.
        'tail', '-f', '/dev/null',
      ], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
    } catch (error) {
      unavailable = true;
      log('warn', `cannot start systemd-inhibit: ${String(error)}`);
      return;
    }
    child = spawned;
    // A successful spawn means a lock is (probably) held; clear a prior
    // failure so a recovery is reflected in the status route.
    unavailable = false;
    let stderr = '';
    spawned.stderr?.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-2000); });
    spawned.on('error', (error) => {
      if (child === spawned) child = null;
      unavailable = true;
      log('warn', `systemd-inhibit failed: ${String(error)}`);
    });
    spawned.on('exit', (code, signal) => {
      if (child === spawned) child = null;
      if (disposed) return;
      const intentional = signal === 'SIGTERM';
      if (!intentional) {
        // An unexpected exit means the lock is gone for good until we can
        // successfully start a new inhibitor. Report that honestly.
        unavailable = true;
        log('warn', `systemd-inhibit exited (code ${String(code)}, signal ${String(signal)})${stderr ? `: ${stderr.trim()}` : ''}`);
      }
      if (running.size > 0 && retryTimer === null) {
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (!disposed && running.size > 0 && child === null) {
            // A retry can recover from a transient DBus/polkit hiccup; the
            // status route keeps reporting `unavailable` until it succeeds.
            startInhibitor();
          }
        }, 2000);
      }
    });
    log('info', `inhibitor started (${options.what}); verifying lock`);
  }

  function reconcile() {
    if (disposed) return;
    if (running.size > 0) {
      clearReleaseTimer();
      startInhibitor();
    } else {
      clearReleaseTimer();
      releaseTimer = setTimeout(() => {
        releaseTimer = null;
        if (!disposed && running.size === 0) stopInhibitor();
      }, options.releaseDelayMs);
    }
  }

  const disposers = [];
  disposers.push(ctx.on('api-session/status', (sessionId, isRunning) => {
    if (isRunning) running.add(sessionId);
    else running.delete(sessionId);
    reconcile();
  }));
  disposers.push(ctx.on('api-session/added', (summary) => {
    if (summary.running) running.add(summary.sessionId);
    else running.delete(summary.sessionId);
    reconcile();
  }));
  disposers.push(ctx.on('api-session/removed', (sessionId) => {
    running.delete(sessionId);
    reconcile();
  }));

  /** Read-only aggregate status for the Client Screen Wake Lock. */
  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: options.statusPath,
    auth: 'anonymous',
    handler: (_req, res) => {
      const body = JSON.stringify({
        active: running.size > 0,
        running: running.size,
        inhibitor: child !== null,
        unavailable,
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(body);
    },
  }));

  // Reconcile once at mount so an already-running agent is covered immediately.
  reconcile();

  ctx.effect(() => () => {
    disposed = true;
    clearReleaseTimer();
    for (const dispose of disposers) {
      try { dispose(); } catch { /* ignore */ }
    }
    stopInhibitor();
  }, 'stay-awake: registrations and inhibitor');
}
