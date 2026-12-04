# Review rules for hooks/

- `register.tsx`: `session.start` must stay safe to hear twice for one session (Claude Code 2.1.334 may send it again when a plugin finished loading late). State it resets belongs behind the first start of a session id, and a new reset needs a test that starts twice.
- `$` is always spelled out at the call (`$.fs.write(...)`, `$.tool.register(...)`): never bound to a variable or passed on, or the module does not load.
- `audit()` and the ledger writes never throw into the caller; a failed write is logged and the call goes on.
- A newer option of a `$` call goes through `hooks/compat.ts` (a plain function of what the engine answered), so a test can hand it an engine with the feature and one without.
