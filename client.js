/**
 * Client half of DSH Stay Awake.
 *
 * Polls the Host's status route, holds a Screen Wake Lock while agents run,
 * and renders a clickable status badge in one of three host slots. A settings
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
    const POSITIONS = ['composer', 'header', 'sidebar'];

    const LABELS = {
      active: 'Staying awake',
      idle: 'Sleep allowed',
      noInhibitor: "Can't block sleep",
      screenOff: 'Screen may turn off',
      hidden: 'Screen wake lock paused',
      unknown: 'Status unavailable',
      paused: 'Stay awake paused',
    };

    const POSITION_LABELS = {
      composer: 'Below the composer',
      header: 'In the header',
      sidebar: 'In the sidebar',
    };

    /** The host slot each position maps to, with cost-meter's proven orders. */
    function slotFor(position) {
      if (position === 'header') {
        return { name: 'conversation.session.header.actions', id: 'dsh-stay-awake', order: -5 };
      }
      if (position === 'sidebar') {
        return { name: 'sidebar.footer.action', id: 'dsh-stay-awake', order: 0 };
      }
      return { name: 'conversation.composer.dock', id: 'dsh-stay-awake', order: 6 };
    }

    /** Resolve a single, honest state from the Host response and browser facts. */
    function resolve(data, screenDenied, lockLost) {
      if (!data) return { kind: 'unknown' };
      // Local settings win so a just-completed toggle is reflected immediately.
      if (data.settings && data.settings.enabled === false) return { kind: 'paused' };
      if (!data.active) return { kind: 'idle' };
      if (!data.inhibitor || data.unavailable) return { kind: 'noInhibitor' };
      if (typeof document !== 'undefined' && document.hidden) return { kind: 'hidden' };
      if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return { kind: 'screenOff' };
      if (screenDenied || lockLost) return { kind: 'screenOff' };
      return { kind: 'active' };
    }

    function Badge({ state, onToggle, busy, wide, error }) {
      const kind = state.kind;
      // 'unknown' is neutral (a transient status gap), not a warning.
      const warned = kind === 'noInhibitor' || kind === 'screenOff';
      const paused = kind === 'paused';
      const label = LABELS[kind] ?? LABELS.unknown;
      const dot = kind === 'active' ? 'var(--dsw-alias-state-success-primary)'
        : warned ? 'var(--dsw-alias-state-warn-primary)'
          : 'var(--dsw-alias-state-idle-primary)';
      const tooltip = paused
        ? 'Click to resume staying awake'
        : 'Click to pause staying awake';
      // Stable accessible name: the visible label changes with state, but a
      // toggle button's name must not. State is announced via the live region.
      const action = paused ? 'Resume staying awake' : 'Pause staying awake';
      const button = h('button', {
        type: 'button',
        'aria-label': action,
        'aria-pressed': !paused,
        'aria-disabled': busy ? 'true' : undefined,
        'aria-busy': busy ? 'true' : undefined,
        title: error ? `${label} — ${error}` : `${label} — ${tooltip}`,
        onClick: busy ? undefined : onToggle,
        style: {
          display: 'inline-flex', alignItems: 'center', gap: '6px',
          minWidth: 0, padding: wide === false ? '1px 4px' : '1px 8px',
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
        // In the 56px sidebar rail show only the dot; the aria-label carries
        // the state. This follows cost-meter's compact footer variant.
      }), wide === false ? null : label);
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
    function SettingsPanel({ settings, onPosition, onToggle, busy, error }) {
      return h('div', {
        style: {
          display: 'grid', gap: '10px', margin: '12px 0',
          fontSize: '13px', lineHeight: '1.5',
        },
      },
        h('label', { style: { display: 'grid', gap: '6px', gridTemplateColumns: 'minmax(0, 1fr) auto' } },
          h('span', null, 'Show the status badge'),
          h('select', {
            value: settings.position,
            'aria-disabled': busy ? 'true' : undefined,
            onChange: (event) => onPosition(event.target.value),
            style: {
              border: '.5px solid var(--dsw-alias-border-l1)',
              color: 'inherit', font: 'inherit', background: 'transparent',
              borderRadius: '6px', padding: '5px 9px',
            },
          }, POSITIONS.map((value) => h('option', { key: value, value }, POSITION_LABELS[value]))),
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
        }, settings.enabled ? 'Pause staying awake' : 'Resume staying awake'),
        h('p', { style: { margin: 0, color: 'var(--dsw-alias-label-tertiary)', fontSize: '12px' } },
          'Or click the badge. The setting is global.'),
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
        let settings = { position: 'composer', enabled: true };
        let busy = false;
        let error = null;
        let badgeDisposer = null;
        let badgeRegistered = false;
        let configEpoch = 0;
        const listeners = [];
        const badgeNotify = [];
        const panelNotify = [];

        const publishBadge = () => { for (const fn of badgeNotify) fn({ ...snapshot, busy, error }); };
        const publishPanel = () => { for (const fn of panelNotify) fn({ settings: { ...settings }, busy, error }); };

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
            }, function StatusBadge(props) {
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
                wide: props?.wide,
                onToggle: () => void toggle(current.kind === 'paused'),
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
            };
            if (patch.position !== undefined || !badgeRegistered) registerBadge();
            lastData = effectiveData(lastData);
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

        const toggle = (explicit) => configure({ enabled: explicit ?? !settings.enabled });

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
              };
              const moved = next.position !== settings.position;
              settings = next;
              if (moved || !badgeRegistered) registerBadge();
              publishPanel();
            }
            snapshot = desiredState(data);
            publishBadge();
            const hold = data.active === true && data.inhibitor === true
              && !data.unavailable && !hidden && settings.enabled;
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
            && !lastData.unavailable && !hidden && settings.enabled;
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
            const [current, setCurrent] = React.useState({ settings: { ...settings }, busy, error });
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
              onPosition: (position) => void configure({ position }),
              onToggle: () => void toggle(),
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
