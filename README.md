# DSH Stay Awake

A [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) (DSH)
plugin bundle that keeps your device awake while agents run.

- **Host** (`index.js`) holds one `systemd-inhibit` lock (`--what=sleep:idle --mode=block`) while at least one agent is running, releasing it shortly after the last one goes idle.
- **Client** (`client.js`) requests a browser [Screen Wake Lock](https://developer.mozilla.org/docs/Web/API/Screen_Wake_Lock_API) while a Web GUI tab is visible and shows a status badge below the composer.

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

The defaults are in `cordis.patch.yml`.

## Check it works

- `systemd-inhibit --list` shows a `dsh-stay-awake ... sleep:idle ... block` row.
- `curl http://127.0.0.1:3080/__dsh_stay_awake/status` reports `active` and
  `inhibitor: true` (adjust the port).
- The badge reads **Staying awake** only while the inhibitor is held; other
  states mean no agent is running, the OS inhibitor is unavailable, the browser
  lock was denied or paused, or the status route is unreachable.

## License

MIT — see [LICENSE](LICENSE).
