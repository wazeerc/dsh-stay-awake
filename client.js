/**
 * Client half of DSH Stay Awake.
 *
 * Polls the Host's status route, holds a Screen Wake Lock while agents run,
 * and renders a clickable status badge in one of two host slots. A settings
 * panel on the bundle's Plugins page chooses the slot; clicking the badge
 * pauses or resumes stay-awake. The badge only says "Staying awake" when the
 * Host actually holds the inhibitor.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-stay-awake',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const STATUS_PATH = '/__dsh_stay_awake/status';
    const CONFIG_PATH = '/__dsh_stay_awake/config';
    const POLL_MS = 30000;
    const POSITIONS = ['composer', 'header'];
    const DURATIONS = ['15m', '30m', '1h'];

    const LABELS = {
      active: 'Staying awake',
      idle: 'Sleep allowed',
      noInhibitor: "Can't block sleep",
      screenOff: 'Screen may turn off',
      hidden: 'Screen wake lock paused',
      unknown: 'Status unavailable',
      paused: 'Stay awake paused',
      capReached: 'Stay awake limit reached',
    };

    const POSITION_LABELS = {
      composer: 'Below the composer',
      header: 'In the header',
    };

    const DURATION_LABELS = {
      '15m': '15 minutes',
      '30m': '30 minutes',
      '1h': '1 hour',
    };

    /** The host slot each position maps to. */
    function slotFor(position) {
      if (position === 'header') {
        return { name: 'conversation.session.header.actions', id: 'dsh-stay-awake', order: -5 };
      }
      return { name: 'conversation.composer.dock', id: 'dsh-stay-awake', order: 6 };
    }

    /** Resolve a single, honest state from the Host response and browser facts. */
    function resolve(data, screenDenied, lockLost) {
      if (!data) return { kind: 'unknown' };
      // Local settings win so a just-completed toggle is reflected immediately.
      if (data.settings && data.settings.enabled === false) return { kind: 'paused' };
      // The limit expiring is expected behaviour, not a fault: the device is
      // meant to sleep until the user resumes.
      if (data.capReached === true) return { kind: 'capReached' };
      if (!data.active) return { kind: 'idle' };
      if (!data.inhibitor || data.unavailable) return { kind: 'noInhibitor' };
      if (typeof document !== 'undefined' && document.hidden) return { kind: 'hidden' };
      if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return { kind: 'screenOff' };
      if (screenDenied || lockLost) return { kind: 'screenOff' };
      return { kind: 'active' };
    }

    function Badge({ state, onToggle, busy, error }) {
      const kind = state.kind;
      // 'unknown' is neutral (a transient status gap), not a warning.
      const warned = kind === 'noInhibitor' || kind === 'screenOff';
      const paused = kind === 'paused';
      const limited = kind === 'capReached';
      const label = LABELS[kind] ?? LABELS.unknown;
      const dot = kind === 'active' ? 'var(--dsw-alias-state-success-primary)'
        : warned ? 'var(--dsw-alias-state-warn-primary)'
          : 'var(--dsw-alias-state-idle-primary)';
      const tooltip = limited
        ? 'The time limit expired, so your device can sleep. Click to stay awake for another window.'
        : paused
          ? 'Click to resume staying awake'
          : 'Click to pause staying awake';
      // No aria-pressed: the visible label changes with state, and a toggle
      // button's accessible name must not. Naming the action instead keeps the
      // visible label inside the accessible name (WCAG 2.5.3), while the
      // sibling live region announces state changes.
      const action = limited
        ? 'Stay awake for another window'
        : paused ? 'Resume staying awake' : 'Pause staying awake';
      const button = h('button', {
        type: 'button',
        'aria-label': `${label}. ${action}.`,
        'aria-disabled': busy ? 'true' : undefined,
        'aria-busy': busy ? 'true' : undefined,
        title: error ? `${label} — ${error}` : `${label} — ${tooltip}`,
        onClick: busy ? undefined : onToggle,
        style: {
          display: 'inline-flex', alignItems: 'center', gap: '6px',
          minWidth: 0, padding: '1px 8px',
          border: '1px solid transparent', background: 'transparent',
          borderRadius: 'var(--dsw-radius-sm, 4px)',
          font: 'inherit', cursor: busy ? 'default' : 'pointer',
          fontSize: 'var(--dsh-content-font-size-secondary, 12px)',
          lineHeight: '1.4',
          color: 'var(--dsw-alias-label-secondary)',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          opacity: busy ? 0.6 : 1,
        },
      }, h('span', {
        'aria-hidden': true,
        style: {
          flex: '0 0 auto', width: '7px', height: '7px', borderRadius: '50%',
          background: dot,
        },
      }), label);
      // Announce state changes and errors in a separate live region; keeping
      // the button itself a plain button preserves its interactive semantics.
      return h('span', { style: { display: 'inline-flex', minWidth: 0 } },
        button,
        h('span', {
          role: 'status',
          style: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' },
        }, error ?? (busy ? 'Saving…' : label)),
      );
    }

    /** The dropdown shown on the bundle's own Plugins page. */
    function SettingsPanel({ settings, onPosition, onDuration, onToggle, busy, error, capReached }) {
      const control = {
        border: '.5px solid var(--dsw-alias-border-l1)',
        color: 'inherit', font: 'inherit', background: 'transparent',
        borderRadius: '6px', padding: '5px 9px',
      };
      const row = { display: 'grid', gap: '6px', gridTemplateColumns: 'minmax(0, 1fr) auto' };
      return h('div', {
        style: {
          display: 'grid', gap: '10px', margin: '12px 0',
          fontSize: '13px', lineHeight: '1.5',
        },
      },
        h('label', { style: row },
          h('span', null, 'Show the status badge'),
          h('select', {
            value: settings.position,
            'aria-disabled': busy ? 'true' : undefined,
            onChange: (event) => onPosition(event.target.value),
            style: control,
          }, POSITIONS.map((value) => h('option', { key: value, value }, POSITION_LABELS[value]))),
        ),
        h('label', { style: row },
          h('span', null, 'Stay awake for at most'),
          h('select', {
            value: settings.duration,
            'aria-disabled': busy ? 'true' : undefined,
            onChange: (event) => onDuration(event.target.value),
            style: control,
          }, DURATIONS.map((value) => h('option', { key: value, value }, DURATION_LABELS[value]))),
        ),
        h('button', {
          type: 'button',
          'aria-disabled': busy ? 'true' : undefined,
          onClick: busy ? undefined : onToggle,
          style: {
            justifySelf: 'start',
            border: '.5px solid var(--dsw-alias-border-l1)',
            color: 'inherit', font: 'inherit', background: 'transparent',
            borderRadius: '6px', padding: '5px 10px', cursor: busy ? 'default' : 'pointer',
            opacity: busy ? 0.6 : 1,
          },
        }, capReached
          ? 'Stay awake for another window'
          : settings.enabled ? 'Pause staying awake' : 'Resume staying awake'),
        h('p', { style: { margin: 0, color: 'var(--dsw-alias-label-tertiary)', fontSize: '12px' } },
          'Or click the badge. The setting is global. When the limit expires your device can sleep until you resume.'),
        error ? h('p', { role: 'alert', style: { margin: 0, color: 'var(--dsw-alias-state-error-primary)', fontSize: '12px' } }, error) : null,
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = ctx.get('slots');
        let disposed = false;
        let wakeLock = null;
        let lockOp = Promise.resolve();
        let pollSeq = 0;
        let screenDenied = false;
        let lockLost = false;
        let hidden = typeof document !== 'undefined' && document.hidden;
        let lastData = null;
        let snapshot = { kind: 'unknown' };
        let settings = { position: 'composer', enabled: true, duration: '15m' };
        let capReached = false;
        let busy = false;
        let error = null;
        let badgeDisposer = null;
        let badgeRegistered = false;
        let configEpoch = 0;
        const listeners = [];
        const badgeNotify = [];
        const panelNotify = [];

        const publishBadge = () => { for (const fn of badgeNotify) fn({ ...snapshot, busy, error }); };
        const publishPanel = () => {
          for (const fn of panelNotify) fn({ settings: { ...settings }, busy, error, capReached });
        };

        /** Local settings win so a just-completed toggle is not overridden by a stale response. */
        function effectiveData(data) {
          return data ? { ...data, settings: { ...(data.settings ?? {}), ...settings } } : data;
        }
        function desiredState(data) { return resolve(effectiveData(data), screenDenied, lockLost); }

        /** Serialize acquire/release so overlapping calls cannot leak a lock. */
        function enqueueLock(shouldHold) {
          lockOp = lockOp.then(async () => {
            if (disposed) return;
            if (!shouldHold) {
              const lock = wakeLock;
              wakeLock = null;
              if (lock !== null) { try { await lock.release(); } catch { /* gone */ } }
              return;
            }
            if (wakeLock !== null || typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
            try {
              const lock = await navigator.wakeLock.request('screen');
              if (disposed || !shouldHold || typeof document !== 'undefined' && document.hidden) {
                try { await lock.release(); } catch { /* gone */ }
                return;
              }
              wakeLock = lock;
              lockLost = false;
              if (screenDenied) screenDenied = false;
              snapshot = desiredState(lastData);
              publishBadge();
              lock.addEventListener?.('release', () => {
                if (wakeLock === lock) {
                  wakeLock = null;
                  // The OS or browser dropped the lock (power saver). Report
                  // it and try to re-acquire on the next poll/visibility.
                  lockLost = true;
                  snapshot = desiredState(lastData);
                  publishBadge();
                }
              });
            } catch {
              // Retryable refusal (low battery, transient). Keep trying later.
              screenDenied = true;
              snapshot = desiredState(lastData);
              publishBadge();
            }
          }).catch(() => {});
          return lockOp;
        }

        /** Re-register the badge in the slot the user chose. */
        function registerBadge() {
          if (disposed || !slots || typeof slots.inject !== 'function') return;
          if (badgeDisposer !== null) { try { badgeDisposer(); } catch { /* ignore */ } badgeDisposer = null; }
          const target = slotFor(settings.position);
          try {
            badgeDisposer = slots.inject(target.name, () => slots.register({
              name: target.name, id: target.id, order: target.order,
            }, function StatusBadge() {
              const [current, setCurrent] = React.useState({ ...snapshot, busy, error });
              React.useEffect(() => {
                badgeNotify.push(setCurrent);
                return () => {
                  const index = badgeNotify.indexOf(setCurrent);
                  if (index >= 0) badgeNotify.splice(index, 1);
                };
              }, []);
              return h(Badge, {
                state: current,
                busy: current.busy,
                error: current.error,
                onToggle: () => void act(current.kind),
              });
            }));
            badgeRegistered = true;
          } catch (cause) {
            logClient('badge registration failed', cause);
            badgeDisposer = null;
          }
        }

        function logClient(message, cause) {
          try { console.error(`stay-awake: ${message}`, cause); } catch { /* ignore */ }
        }

        /** Send a settings patch, then refresh badge + panel from the answer. */
        async function configure(patch) {
          if (busy || disposed) return;
          busy = true;
          error = null;
          const epoch = ++configEpoch;
          publishBadge();
          publishPanel();
          try {
            const response = await fetch(CONFIG_PATH, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(patch),
              cache: 'no-store',
            });
            const data = await response.json();
            if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${String(response.status)}`);
            settings = {
              position: POSITIONS.includes(data.settings.position) ? data.settings.position : 'composer',
              enabled: data.settings.enabled !== false,
              duration: DURATIONS.includes(data.settings.duration) ? data.settings.duration : '15m',
            };
            capReached = data.capReached === true;
            if (patch.position !== undefined || !badgeRegistered) registerBadge();
            // Fold the answer back so the badge does not wait for the next poll.
            lastData = effectiveData({ ...(lastData ?? {}), capReached, remainingMs: data.remainingMs ?? null });
          } catch (cause) {
            error = cause instanceof Error ? cause.message : String(cause);
          } finally {
            busy = false;
            snapshot = desiredState(lastData);
            publishBadge();
            publishPanel();
            void poll();
          }
        }

        /** Pick the right patch for what the user is asking for. */
        function act(kind) {
          if (kind === 'capReached') return configure({ resume: true });
          // The badge reports what is happening; the panel button reports the
          // setting, so fall back to it when no badge state was passed.
          const currentlyPaused = kind === undefined ? !settings.enabled : kind === 'paused';
          return configure({ enabled: currentlyPaused });
        }

        async function poll() {
          if (disposed) return;
          const seq = ++pollSeq;
          const epoch = configEpoch;
          try {
            const response = await fetch(STATUS_PATH, { cache: 'no-store' });
            if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
            const data = await response.json();
            // Suppress a response that raced a local settings write, so the
            // badge cannot briefly revert to the pre-toggle state.
            if (disposed || seq !== pollSeq || busy || epoch !== configEpoch) return;
            lastData = data;
            if (data.settings) {
              const next = {
                position: POSITIONS.includes(data.settings.position) ? data.settings.position : 'composer',
                enabled: data.settings.enabled !== false,
                duration: DURATIONS.includes(data.settings.duration) ? data.settings.duration : '15m',
              };
              const moved = next.position !== settings.position;
              settings = next;
              if (moved || !badgeRegistered) registerBadge();
            }
            capReached = data.capReached === true;
            publishPanel();
            snapshot = desiredState(data);
            publishBadge();
            const hold = data.active === true && data.inhibitor === true
              && !data.unavailable && !hidden && settings.enabled && !capReached;
            void enqueueLock(hold);
          } catch {
            if (disposed || seq !== pollSeq || busy || epoch !== configEpoch) return;
            lastData = null;
            snapshot = { kind: 'unknown' };
            publishBadge();
            void enqueueLock(false);
          }
          // Register only after the first status has arrived, so the badge
          // never flashes in the default slot on page load.
          if (!badgeRegistered && !disposed) registerBadge();
        }

        const onVisibility = () => {
          if (disposed) return;
          hidden = typeof document !== 'undefined' && document.hidden;
          snapshot = desiredState(lastData);
          publishBadge();
          const hold = lastData?.active === true && lastData.inhibitor === true
            && !lastData.unavailable && !hidden && settings.enabled && !capReached;
          void enqueueLock(hold);
        };
        if (typeof document !== 'undefined') {
          document.addEventListener('visibilitychange', onVisibility);
          listeners.push(() => document.removeEventListener('visibilitychange', onVisibility));
        }
        // A second tab may have changed the global settings; pick them up as
        // soon as this tab is focused again instead of waiting for the poll.
        const onFocus = () => { void poll(); };
        if (typeof window !== 'undefined') {
          window.addEventListener('focus', onFocus);
          listeners.push(() => window.removeEventListener('focus', onFocus));
        }

        const timer = setInterval(() => { void poll(); }, POLL_MS);
        listeners.push(() => clearInterval(timer));

        const remote = ctx.get('remote');
        if (remote && typeof remote.$on === 'function') {
          try {
            const off = remote.$on('api-session/status', () => { void poll(); });
            if (typeof off === 'function') listeners.push(off);
          } catch { /* ignore */ }
        }

        // The bundle's own configuration page.
        if (slots && typeof slots.inject === 'function') {
          listeners.push(slots.inject('plugins.bundle.config', () => slots.register({
            name: 'plugins.bundle.config',
            key: '@local/dsh-stay-awake',
          }, function StayAwakeSettings() {
            const [current, setCurrent] = React.useState({ settings: { ...settings }, busy, error, capReached });
            React.useEffect(() => {
              panelNotify.push(setCurrent);
              return () => {
                const index = panelNotify.indexOf(setCurrent);
                if (index >= 0) panelNotify.splice(index, 1);
              };
            }, []);
            return h(SettingsPanel, {
              settings: current.settings,
              busy: current.busy,
              error: current.error,
              capReached: current.capReached,
              onPosition: (position) => void configure({ position }),
              onDuration: (duration) => void configure({ duration }),
              onToggle: () => void act(current.capReached ? 'capReached' : undefined),
            });
          })));
        }

        void poll();

        ctx.effect(() => () => {
          disposed = true;
          for (const dispose of listeners) { try { dispose(); } catch { /* ignore */ } }
          if (badgeDisposer !== null) { try { badgeDisposer(); } catch { /* ignore */ } }
          void enqueueLock(false);
        }, 'stay-awake: wake lock, badge and settings');
      },
    };
  },
});
