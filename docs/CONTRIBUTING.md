# Contributing to Edge Graph

| What you want to do | Where to go |
| --- | --- |
| Report a suspected vulnerability | [Private security report](https://github.com/tannerwj/edge-graph-db/security/advisories/new) |
| Report a bug, request a feature, or correct the docs | [Open a public issue](https://github.com/tannerwj/edge-graph-db/issues/new/choose) |
| Ask for installation, query, or deployment help | [Discussions Q&A](https://github.com/tannerwj/edge-graph-db/discussions/new?category=q-a) |
| Share feedback or discuss an idea | [Ideas](https://github.com/tannerwj/edge-graph-db/discussions/new?category=ideas) |

Search existing issues or discussions first. If you find the same problem, add your version, a small example, or a workaround to that thread. Issues, discussions, and pull requests are public. Use synthetic examples and remove tokens, private graph data, and sensitive logs.

## Send a change

Fork the repository, branch from `master`, and open a pull request against `master`. Describe the behavior a user will see, link a related issue if one exists, and say how you verified the change. Small documentation fixes can go straight to a pull request.

For code changes, use Node 24, run `npm ci` and `node scripts/setup.mjs`, then exercise the affected interface. For a bug fix, include a case that fails before the fix and passes afterward. For a performance change, include the workload, client location, and before-and-after measurements. [Verification commands](VERIFICATION.md)
