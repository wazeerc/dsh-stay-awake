/**
 * Host half of DSH Stay Awake.
 *
 * Holds one `systemd-inhibit` process for as long as at least one DSH agent is
 * running and the user has not paused it. Serves a read-only JSON status route
 * and a config route for the Client half. All registrations are owned by this
 * plugin's effect so unloading releases the inhibitor and removes the routes.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const DEFAULTS = {
  what: 'sleep:idle',
  releaseDelayMs: 1500,
  statusPath: '/__dsh_stay_awake/status',
  configPath: '/__dsh_stay_awake/config',
};

// Slots proven to render this badge reliably. The sidebar footer is omitted:
// cost-meter's tall footer-stack occupies that flex row and crowds the badge out.
const POSITIONS = ['composer', 'header'];
/** Allowed awake-time presets, in milliseconds. */
const DURATIONS = { '15m': 15 * 60 * 1000, '30m': 30 * 60 * 1000, '1h': 60 * 60 * 1000 };
const DEFAULT_SETTINGS = { position: 'composer', enabled: true, duration: '15m' };

/** Validate and normalize the two user-facing settings. */
function normalizeSettings(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    position: POSITIONS.includes(value.position) ? value.position : DEFAULT_SETTINGS.position,
    enabled: typeof value.enabled === 'boolean' ? value.enabled : DEFAULT_SETTINGS.enabled,
    // Object.hasOwn, so an inherited key like `constructor` is not accepted.
    duration: Object.hasOwn(DURATIONS, value.duration) ? value.duration : DEFAULT_SETTINGS.duration,
  };
}

/**
 * Resolve the plugin-owned settings file, creating its directory on demand.
 * Precedence matches DSH's own home-path helper: `$DSH_HOME` when set and
 * non-blank, otherwise `~/.dsh`. It must not depend on the Host's cwd, which
 * differs between launch modes.
 */
function settingsFile() {
  const override = process.env.DSH_HOME;
  const home = typeof override === 'string' && override.trim().length > 0
    ? override
    : join(homedir(), '.dsh');
  const base = join(home, 'storages', 'dsh-stay-awake');
  mkdirSync(base, { recursive: true, mode: 0o700 });
  return join(base, 'settings.json');
}

function readSettings() {
  try {
    return normalizeSettings(JSON.parse(readFileSync(settingsFile(), 'utf8')));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function writeSettings(value) {
  const next = normalizeSettings(value);
  const file = settingsFile();
  // Atomic replacement: readers see either the old or the complete new file.
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(next), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
  } catch (error) {
    try { unlinkSync(temp); } catch { /* ignore */ }
    throw error;
  }
  return next;
}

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
      const configPath = typeof value.configPath === 'string' && value.configPath.startsWith('/')
        ? value.configPath
        : DEFAULTS.configPath;
      return { value: { what, releaseDelayMs, statusPath, configPath } };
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
  let capTimer = null;
  let windowStartedAt = 0;
  /** Set when the awake limit expired; cleared only by an explicit resume. */
  let capReached = false;
  let disposed = false;
  let settings = readSettings();

  function clearReleaseTimer() {
    if (releaseTimer !== null) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
  }

  function clearCap() {
    if (capTimer !== null) {
      clearTimeout(capTimer);
      capTimer = null;
    }
    windowStartedAt = 0;
  }

  /** Start the awake-limit clock for the current stretch, if not already running. */
  function armCap() {
    if (capTimer !== null || disposed) return;
    windowStartedAt = Date.now();
    capTimer = setTimeout(() => {
      capTimer = null;
      if (disposed) return;
      // A hard stop: the device must be allowed to sleep, and it stays that way
      // until the user resumes. Auto-rearming on the next run would keep the
      // device awake indefinitely, which is exactly what the limit prevents.
      capReached = true;
      log('warn', `awake limit of ${settings.duration} reached; releasing the inhibitor`);
      reconcile();
    }, DURATIONS[settings.duration]);
  }

  /** Milliseconds left in the current awake window, or null when not running. */
  function remainingMs() {
    if (capTimer === null || windowStartedAt === 0) return null;
    return Math.max(0, DURATIONS[settings.duration] - (Date.now() - windowStartedAt));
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
    // systemd-inhibit execs its child, so one process holds the lock. Kill the
    // whole detached process group so no `tail` is orphaned either way.
    try {
      if (current.pid && current.pid > 0) process.kill(-current.pid, 'SIGTERM');
    } catch {
      try { current.kill('SIGTERM'); } catch { /* already gone */ }
    }
  }

  function startInhibitor() {
    if (disposed || !settings.enabled || capReached || child !== null) return;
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
    armCap();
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
        // Only arm a retry while the user still wants the inhibitor; otherwise
        // pausing would schedule a pointless timer on every process exit.
        if (!settings.enabled || capReached) return;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (!disposed && settings.enabled && !capReached && running.size > 0 && child === null) {
            // A retry can recover from a transient DBus/polkit hiccup; the
            // status route keeps reporting `unavailable` until it succeeds.
            startInhibitor();
          }
        }, 2000);
      }
    });
    log('info', `inhibitor process started (${options.what})`);
  }

  function reconcile() {
    if (disposed) return;
    if (!settings.enabled) {
      clearReleaseTimer();
      clearCap();
      stopInhibitor();
    } else if (capReached) {
      clearReleaseTimer();
      stopInhibitor();
    } else if (running.size > 0) {
      clearReleaseTimer();
      startInhibitor();
      // Invariant: a held inhibitor always carries a limit. Re-arming here
      // covers an inhibitor that was already up (for example after the user
      // changed the duration mid-window, which clears the old clock).
      if (child !== null) armCap();
    } else {
      clearReleaseTimer();
      // The stretch ended normally, so the next run gets a fresh window.
      clearCap();
      releaseTimer = setTimeout(() => {
        releaseTimer = null;
        if (!disposed && running.size === 0) stopInhibitor();
      }, options.releaseDelayMs);
    }
  }

  const disposers = [];
  // A detached inhibitor would outlive a hard Host exit and keep blocking
  // sleep with no process left to release it. `exit` handlers may only run
  // synchronous work, which is all a kill needs.
  const killOnExit = () => {
    const current = child;
    child = null;
    if (current === null) return;
    try {
      if (current.pid && current.pid > 0) process.kill(-current.pid, 'SIGTERM');
    } catch {
      try { current.kill('SIGTERM'); } catch { /* already gone */ }
    }
  };
  process.once('exit', killOnExit);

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
        capReached,
        remainingMs: remainingMs(),
        settings: {
          position: settings.position,
          enabled: settings.enabled,
          duration: settings.duration,
        },
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(body);
    },
  }));

  /** Read the two user settings, or merge a validated patch into them. */
  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: options.configPath,
    auth: 'anonymous',
    handler: (req, res) => {
      const send = (status, payload) => {
        const body = JSON.stringify(payload);
        res.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Length': Buffer.byteLength(body),
        });
        res.end(body);
      };
      if (req.method === 'GET') {
        send(200, { ok: true, settings: { ...settings }, capReached, remainingMs: remainingMs() });
        return;
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'GET, POST');
        send(405, { ok: false, error: 'method not allowed' });
        return;
      }
      let raw = '';
      let settled = false;
      const finish = (status, payload) => {
        if (settled) return;
        settled = true;
        send(status, payload);
      };
      // Mutating this route changes global behavior. Require the request to
      // come from the GUI itself, not a cross-site page or a remote visitor.
      const site = req.headers['sec-fetch-site'];
      const origin = req.headers.origin;
      const own = origin === undefined
        ? true
        : origin === `http://${String(req.headers.host ?? '')}`
          || origin === `https://${String(req.headers.host ?? '')}`;
      if (site !== undefined && site !== 'same-origin' && site !== 'none') {
        finish(403, { ok: false, error: 'cross-site request refused' });
        return;
      }
      if (!own) {
        finish(403, { ok: false, error: 'cross-origin request refused' });
        return;
      }
      req.on('data', (chunk) => {
        raw += String(chunk);
        if (raw.length > 4096) {
          finish(413, { ok: false, error: 'body too large' });
          req.destroy();
        }
      });
      req.on('error', () => finish(400, { ok: false, error: 'bad request' }));
      req.on('end', () => {
        if (settled) return;
        let patch;
        try { patch = JSON.parse(raw || '{}'); } catch {
          finish(400, { ok: false, error: 'invalid JSON' });
          return;
        }
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
          finish(400, { ok: false, error: 'expected an object' });
          return;
        }
        const keys = Object.keys(patch);
        if (keys.some((key) => key !== 'position' && key !== 'enabled' && key !== 'duration' && key !== 'resume')) {
          finish(400, { ok: false, error: 'unknown setting' });
          return;
        }
        if (keys.length === 0) {
          finish(400, { ok: false, error: 'no settings supplied' });
          return;
        }
        const candidate = { ...settings };
        if ('resume' in patch && typeof patch.resume !== 'boolean') {
          finish(400, { ok: false, error: 'invalid resume' });
          return;
        }
        // `resume` grants a fresh awake window after the limit expired, and
        // implies the user wants stay-awake on.
        if (patch.resume === true) candidate.enabled = true;
        if ('duration' in patch) {
          if (!Object.hasOwn(DURATIONS, patch.duration)) {
            finish(400, { ok: false, error: 'invalid duration' });
            return;
          }
          candidate.duration = patch.duration;
        }
        if ('position' in patch) {
          if (!POSITIONS.includes(patch.position)) {
            finish(400, { ok: false, error: 'invalid position' });
            return;
          }
          candidate.position = patch.position;
        }
        if ('enabled' in patch) {
          if (typeof patch.enabled !== 'boolean') {
            finish(400, { ok: false, error: 'invalid enabled' });
            return;
          }
          candidate.enabled = patch.enabled;
        }
        try {
          settings = writeSettings(candidate);
        } catch (error) {
          finish(500, { ok: false, error: String(error) });
          return;
        }
        if (patch.resume === true) {
          capReached = false;
          clearCap();
        }
        // Switching stay-awake back on always grants a fresh window; otherwise
        // a stale expired limit would silently keep the inhibitor off.
        if (patch.enabled === true) {
          capReached = false;
          clearCap();
        }
        // A changed duration must not silently extend or shorten the running
        // window: restart the clock from now.
        if ('duration' in patch && child !== null) {
          clearCap();
        }
        reconcile();
        log('info', `settings updated: position=${settings.position} enabled=${String(settings.enabled)} duration=${settings.duration}`);
        finish(200, { ok: true, settings: { ...settings }, capReached, remainingMs: remainingMs() });
      });
    },
  }));

  // Reconcile once at mount so an already-running agent is covered immediately.
  reconcile();

  ctx.effect(() => () => {
    disposed = true;
    clearReleaseTimer();
    clearCap();
    process.off('exit', killOnExit);
    for (const dispose of disposers) {
      try { dispose(); } catch { /* ignore */ }
    }
    stopInhibitor();
  }, 'stay-awake: registrations and inhibitor');
}
