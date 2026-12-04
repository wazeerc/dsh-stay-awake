/**
 * Client half of DSH Stay Awake.
 *
 * Polls the Host's read-only status route and holds a Screen Wake Lock whenever
 * agents are running. A small badge in conversation.composer.dock reports the
 * state. The badge only claims "Staying awake" when the Host actually reports
 * an inhibitor, so it can never show a false success.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-stay-awake',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const STATUS_PATH = '/__dsh_stay_awake/status';
    const POLL_MS = 30000;

    const LABELS = {
      active: 'Staying awake',
      idle: 'Sleep allowed',
      noInhibitor: "Can't block sleep",
      screenOff: 'Screen may turn off',
      hidden: 'Screen wake lock paused',
      unknown: 'Status unavailable',
    };

    /** Resolve a single, honest state from the Host response and browser facts. */
    function resolve(data, screenDenied) {
      if (!data) return { kind: 'unknown' };
      if (!data.active) return { kind: 'idle' };
      if (!data.inhibitor || data.unavailable) return { kind: 'noInhibitor' };
      if (typeof document !== 'undefined' && document.hidden) return { kind: 'hidden' };
      if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return { kind: 'screenOff' };
      if (screenDenied) return { kind: 'screenOff' };
      return { kind: 'active' };
    }

    function Badge({ state }) {
      const kind = state.kind;
      // Only warnings are announced; the routine awake/idle flip would be a
      // noisy live-region update on every turn.
      const warned = kind === 'noInhibitor' || kind === 'screenOff' || kind === 'unknown';
      const label = LABELS[kind] ?? LABELS.unknown;
      const dot = kind === 'active' ? 'var(--dsw-alias-state-success-primary)'
        : warned ? 'var(--dsw-alias-state-warn-primary)'
          : 'var(--dsw-alias-state-idle-primary)';
      return h('span', {
        role: warned ? 'status' : undefined,
        title: label,
        style: {
          display: 'inline-flex', alignItems: 'center', gap: '6px',
          minWidth: 0, padding: '1px 8px',
          borderRadius: 'var(--dsw-radius-sm, 4px)',
          fontSize: 'var(--dsh-content-font-size-secondary, 12px)',
          lineHeight: '1.4',
          color: 'var(--dsw-alias-label-secondary)',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        },
      }, h('span', {
        'aria-hidden': true,
        style: {
          flex: '0 0 auto', width: '7px', height: '7px', borderRadius: '50%',
          background: dot,
        },
      }), label);
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = ctx.get('slots');
        let disposed = false;
        let wakeLock = null;
        /** Serializes acquire/release so overlapping calls cannot leak a lock. */
        let lockOp = Promise.resolve();
        /** Monotonic token: only the newest poll may publish state. */
        let pollSeq = 0;
        let screenDenied = false;
        let hidden = typeof document !== 'undefined' && document.hidden;
        let snapshot = { kind: 'unknown' };
        const listeners = [];
        const notify = [];

        const publish = () => { for (const fn of notify) fn({ ...snapshot }); };

        function desiredState(data) {
          return resolve(data, screenDenied);
        }

        /** Enqueue one lock operation; its result is applied when it settles. */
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
              // Re-check after the await: state may have changed meanwhile.
              if (disposed || !shouldHold || typeof document !== 'undefined' && document.hidden) {
                try { await lock.release(); } catch { /* gone */ }
                return;
              }
              wakeLock = lock;
              if (screenDenied) { screenDenied = false; publish(); }
              lock.addEventListener?.('release', () => {
                if (wakeLock === lock) wakeLock = null;
                // Visibility changes re-acquire; a spontaneous release while
                // visible is retried through the next poll.
              });
            } catch {
              // Retryable (low battery, transient refusal). Keep trying on
              // later polls/visibility instead of declaring the API gone.
              screenDenied = true;
              snapshot = desiredState(lastData);
              publish();
            }
          }).catch(() => {});
          return lockOp;
        }

        let lastData = null;

        async function poll() {
          if (disposed) return;
          const seq = ++pollSeq;
          try {
            const response = await fetch(STATUS_PATH, { cache: 'no-store' });
            if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
            const data = await response.json();
            if (disposed || seq !== pollSeq) return; // stale response
            lastData = data;
            snapshot = desiredState(data);
            publish();
            const hold = data.active === true && data.inhibitor === true
              && !data.unavailable && !hidden;
            void enqueueLock(hold);
          } catch {
            if (disposed || seq !== pollSeq) return;
            // A failed poll is not proof that sleep is allowed; report unknown.
            lastData = null;
            snapshot = { kind: 'unknown' };
            publish();
            void enqueueLock(false);
          }
        }

        const onVisibility = () => {
          if (disposed) return;
          hidden = typeof document !== 'undefined' && document.hidden;
          snapshot = desiredState(lastData);
          publish();
          const hold = lastData?.active === true && lastData.inhibitor === true
            && !lastData.unavailable && !hidden;
          void enqueueLock(hold);
        };
        if (typeof document !== 'undefined') {
          document.addEventListener('visibilitychange', onVisibility);
          listeners.push(() => document.removeEventListener('visibilitychange', onVisibility));
        }

        const timer = setInterval(() => { void poll(); }, POLL_MS);
        listeners.push(() => clearInterval(timer));
        void poll();

        // Host status events make the badge react immediately. Remote events
        // are optional; polling alone is sufficient when they are absent.
        const remote = ctx.get('remote');
        if (remote && typeof remote.$on === 'function') {
          try {
            const off = remote.$on('api-session/status', () => { void poll(); });
            if (typeof off === 'function') listeners.push(off);
          } catch { /* ignore */ }
        }

        if (slots && typeof slots.inject === 'function') {
          listeners.push(slots.inject('conversation.composer.dock', () => slots.register({
            name: 'conversation.composer.dock',
            id: 'dsh-stay-awake',
            order: 6,
          }, function StatusBadge() {
            const [current, setCurrent] = React.useState({ ...snapshot });
            React.useEffect(() => {
              notify.push(setCurrent);
              return () => {
                const index = notify.indexOf(setCurrent);
                if (index >= 0) notify.splice(index, 1);
              };
            }, []);
            return h(Badge, { state: current });
          })));
        }

        ctx.effect(() => () => {
          disposed = true;
          for (const dispose of listeners) { try { dispose(); } catch { /* ignore */ } }
          void enqueueLock(false);
        }, 'stay-awake: wake lock and badge');
      },
    };
  },
});
