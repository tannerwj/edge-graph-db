# Edge Graph development

The default branch is `master`. Base feature branches, worktrees and pull requests on `master`.

Use the checkout's pinned cf CLI and the release path in [README.md](README.md). The current architecture and supported operations are in [docs/API.md](docs/API.md). Deployment and verification are documented in [docs/INSTALL.md](docs/INSTALL.md) and [docs/VERIFICATION.md](docs/VERIFICATION.md).

Follow the [engineering handbook](https://github.com/tannerwj/engineering-handbook/tree/8d6810eed895ebc1d605206f0e8214f2caef5a97) and [coding standards](https://gist.github.com/tannerwj/defd95424231e010c3c3220cfe15f2fb). Run npm run typecheck, npm run gates and npm run test:local. Verify scoped access, a failing atomic write and the served version when changing persistence or authorization. Keep credentials under ignored local paths. Reserve staging for load tests. Record the workload and client location with latency claims.

Public contributions describe the user-visible behavior and its verification. Omit internal tooling and tool-related co-author trailers.
