# DSH Stay Awake

A [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) (DSH)
plugin bundle that keeps your device awake while agents run.

- **Host** (`index.js`) holds one `systemd-inhibit` lock (`--what=sleep:idle --mode=block`) while at least one agent is running, releasing it shortly after the last one goes idle.
- **Client** (`client.js`) requests a browser [Screen Wake Lock](https://developer.mozilla.org/docs/Web/API/Screen_Wake_Lock_API) while a Web GUI tab is visible and shows a clickable status badge.

The halves are independent: if the OS inhibitor is unavailable, the browser lock
still works, and vice versa. A hidden tab releases the browser lock; Firefox and
restricted Safari setups do not support it.

Suspend is blocked only when the DSH **Host** runs on Linux with systemd/logind
and has `systemd-inhibit` and `tail` on `PATH`; on macOS, Windows, and Linux
without systemd, only the screen stays on. Only `sleep` and `idle` are inhibited
— not hibernate, shutdown, or lid-close. Requires DSH `>=0.2.3-alpha.3`.

## Install

In DSH, **Plugins → Add plugin** and select this directory (or clone the repo
and add it the same way). No dependencies or build step; edits take effect after
the next profile recomposition.

## Configuration

Edit `config` in `cordis.patch.yml`, or override it in your profile's patch
layer to survive upgrades:

| Key | Default | Meaning |
| --- | --- | --- |
| `what` | `sleep:idle` | Passed to `systemd-inhibit --what`. |
| `releaseDelayMs` | `1500` | Grace period in ms (0–60000) before releasing the inhibitor. |
| `statusPath` | `/__dsh_stay_awake/status` | Read-only JSON status route the Client polls. |
| `configPath` | `/__dsh_stay_awake/config` | GET/POST route for the user settings below. |

The defaults are in `cordis.patch.yml`.

### Where the badge appears

Open **Plugins → Installed → Stay awake while agents run** in the Web GUI. The
plugin's page has a **Show the status badge** dropdown with two positions, and
a **Stay awake for at most** dropdown, and a pause/resume button:

| Value | Host slot | Where it renders |
| --- | --- | --- |
| `composer` (default) | `conversation.composer.dock` | Below the message composer |
| `header` | `conversation.session.header.actions` | In the session header, beside the title |

Both settings are **global**: they apply to every session and every browser
tab. Other tabs adopt a change on their next status poll (30 s) or as soon as
the tab is focused. They are saved in
`$DSH_HOME/storages/dsh-stay-awake/settings.json`, not in the profile patch, so
changing it does not restart the plugin.

The left sidebar footer is deliberately **not** offered. Cost-meter injects a
tall stack into `sidebar.footer.action` and restructures that shared flex row;
the badge could not be made reliably visible there, so a saved `sidebar` value
now falls back to `composer`.

### Time limit

Stay-awake never runs forever. Every stretch is capped by **Stay awake for at
most**, which offers `15 minutes` (default), `30 minutes`, or `1 hour`:

| Value | Window |
| --- | --- |
| `15m` (default) | 15 minutes |
| `30m` | 30 minutes |
| `1h` | 1 hour |

The clock starts when the first inhibitor is acquired and keeps running across
turns, so a busy session cannot extend it. When it expires the Host releases
the lock, the Client releases the Screen Wake Lock, and the badge reads **Stay
awake limit reached** with a muted dot. Your normal sleep settings then apply.

Expiry is a **hard stop**: it does not re-arm on the next agent run, because
back-to-back runs would otherwise keep the device awake indefinitely. Click the
badge (or the plugin page's button) to grant another window; that also turns
stay-awake back on. Changing the duration starts a fresh window from now rather
than silently shortening or extending the current one.

### Pause and resume

Click the badge (or the button on the plugin's page) to pause stay-awake. The
Host releases the `systemd-inhibit` lock and the Client releases the Screen
Wake Lock; the badge reads **Stay awake paused** with a muted dot. Click again
to resume. While paused, no inhibitor is held even if agents are running. The
plugin's page always offers the pause/resume button, so you can resume even
when no session is open and the badge is not visible.

## Check it works

- `systemd-inhibit --list` shows a `dsh-stay-awake ... sleep:idle ... block` row.
- `curl http://127.0.0.1:3080/__dsh_stay_awake/status` reports `active` and
  `inhibitor: true` (adjust the port).
- `curl http://127.0.0.1:3080/__dsh_stay_awake/config` returns
  `{"ok":true,"settings":{"position":"composer","enabled":true,"duration":"15m"}}`. To change
  it: `curl -X POST -H 'Content-Type: application/json' -d
  '{"position":"header"}' http://127.0.0.1:3080/__dsh_stay_awake/config`.
  The POST route only accepts same-origin requests and the keys `position`,
  `enabled`, `duration`, and `resume`; other keys, methods, and cross-site
  requests are rejected. The status route also reports `capReached` and
  `remainingMs`.
- The badge reads **Staying awake** only while the inhibitor is held; other
  states mean no agent is running, the OS inhibitor is unavailable, the browser
  lock was denied or paused, stay-awake was paused by the user, or the status
  route is unreachable.

## License

MIT — see [LICENSE](LICENSE).
