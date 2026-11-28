# Power · Auto-shutdown when task completes

A power button in the DSH composer toolbar: arm it, and the machine shuts down with a countdown once every task finishes and the session goes idle. You can cancel at any point during the countdown.

## 1. Purpose & core features

- **Watches task progress**: continuously monitors the running / idle status of the current session (root agent).
- **Countdown shutdown on completion**: when all tasks are done and the session returns to idle, it starts a countdown and triggers the system shutdown.
- **Cancellable during countdown**: click the power button again during the countdown to cancel the shutdown; the icon returns to the unarmed state.
- **One-tap arm / disarm**: click the power button to toggle between armed and unarmed; the armed state is persisted.

## 2. State & icon appearance

| State | Color | Animation | Trigger |
| --- | --- | --- | --- |
| Unarmed | Gray (dim, low saturation) | None | Initial state; click the power button to arm |
| Armed | Green | Steady (soft glow) | Click the power button while unarmed |
| Shutting down | Green | Pulse (dim/bright cycle, ~1.3s) | Entered automatically once all tasks complete and the shutdown conditions are met |
| Cancelled | Amber | Brief flash (~2s), then back to unarmed | Click the power button during the countdown to cancel |

> Hovering the "shutting down" icon shows the remaining seconds and a "click to cancel" hint.

## 3. Anti-accidental-shutdown design

- **Confirms tasks actually ran**: shutdown only triggers when the plugin observed tasks running and then all returning to idle; an idle state with no tasks ever run **never** triggers a shutdown.
- **Re-running during countdown cancels immediately**: if any session starts running again while the countdown is in progress, the system shutdown is revoked immediately (the button stays armed, waiting for the next completion).
- **Success-only by default**: `onlyOnSuccess` defaults to true — if any session in this batch errors, no shutdown happens; can be changed in the config to allow shutdown on errors.
- **State persistence**: the armed state is saved to `$DSH_HOME/dsh-power-off.json` and survives session switches / reloads and DSH restarts.
- **Windows only**: shutdown and cancellation use the system `shutdown.exe`; on other platforms the button works but no shutdown is executed.

## 4. Post-install verification & safe trial

**Verify the install**

- After installing and restarting DSH, a power icon appears in the composer toolbar (dim gray when unarmed).
- Click the power button; the icon turns green (armed), confirming both host and client are ready.

**One full safe trial** (the machine will not actually shut down, because you cancel within the countdown)

1. **Arm**: click the power button; the icon turns green (armed).
2. **Start a simple task**: send a quick instruction in the session (e.g. "reply: ok").
3. **Wait for the countdown**: once the task completes and the session goes idle, the icon pulses green (shutting down); hover to see the remaining seconds.
4. **Cancel mid-countdown and confirm no shutdown**: click the icon before the countdown ends; it flashes amber (cancelled) and the machine stays on.

## 5. Compatibility, permissions & known limits

- **Compatibility**: Windows only (uses the system `shutdown.exe`); on macOS / Linux the button states work but no shutdown is executed. Requires the DSH desktop app and Node.js ≥ 22.
- **Permissions**: no extra system permissions; shutdown / cancellation use the built-in Windows `shutdown` command and do not request administrator rights.
- **Known limits**:
  - Only session (root agent) status is monitored; subagent status is not counted separately.
  - The countdown seconds and shutdown margin are fixed in config and cannot be adjusted per run.
  - Cancelling relies on `shutdown /a`, which may lag slightly in some system states.

## Configuration

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `countdownSec` | number | 60 | Shutdown countdown in seconds (10–600) |
| `marginSec` | number | 5 | Extra margin seconds beyond the countdown (0–60) |
| `onlyOnSuccess` | boolean | true | Only shut down when no session in this batch errored |

## Version & changelog

- **v0.1.0** (current): initial release. Power button, countdown auto-shutdown on task completion, in-countdown cancellation, anti-accidental-shutdown (ran-confirmation / re-run revocation / success-only), state persistence, Windows `shutdown.exe` execution.
