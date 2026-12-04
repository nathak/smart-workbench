# Review rules

What `/code-review` should check in this repository.

- **Guard rules** (anything in `hooks/risk.ts`, `hooks/policy.ts`, the `tool.call` path in `hooks/register.tsx`): a change needs a test that tries to get round it, a long-input timing test, and a README and CHANGELOG line. A guard path never fails open: an error denies or asks, it never allows.
- **Regular expressions that read untrusted text** (commands, paths, file contents, the graph's source files) must run in linear time: no nested quantifiers, no alternations that overlap, no `[\s\S]*` before a literal that may be missing without an anchor that fails fast.
- **Compatibility**: the plugin runs unchanged on older Claude Code. A newer API is feature-detected (look at what is there, never at the version), falls back to what the plugin did before, never raises the minimum version, never adds `engines`, and has a test of its absence. Run `claude plugin test .` with more than one installed Claude Code when an API changes.
- **Behaviour is kept**: a change in what the person sees or what the guard asks needs a CHANGELOG line. README text says what is read, guessed or not supported, never more.
- **The import graph**: a language module imports only `tools/graph-scan.mjs`, is linear in its input, never throws on garbage, and says 'not supported' rather than guessing; an edge joins files of one language family only.
