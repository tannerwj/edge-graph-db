# Report a security vulnerability

Use GitHub’s **Report a vulnerability** form to send a private report to the Edge Graph maintainers. This includes suspected cross-graph data exposure, a read grant that can write, a revoked grant that still works, or disclosure of a private backup. [Open a private report](https://github.com/tannerwj/edge-graph-db/security/advisories/new)

Include the affected version or commit, the interface involved, the access level the caller had, and the impact you observed. A minimal example using synthetic data is helpful. Omit live credentials, account identifiers, and customer graph contents. If a credential was exposed, rotate it in the affected installation. [Credential rotation](OPERATIONS.md#rotate-an-owner-key)

Use the private report thread for follow-up and coordination before public disclosure. For ordinary bugs, documentation corrections, or feature requests, [open a public issue](https://github.com/tannerwj/edge-graph-db/issues/new/choose).
