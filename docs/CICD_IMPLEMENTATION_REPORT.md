# DealFlow CI/CD implementation report

Validated locally on 6 December 2026.

## Starting point and scope

The repository had one GitHub Actions workflow. Separate Node.js 24 jobs installed locked dependencies and ran backend lint, formatting and single-worker tests, and frontend lint, formatting, type checks, tests and build. The local Compose stack ran the Express API, an outbox worker from the same backend image, the Vite site behind Nginx and a hardened ClamAV container. The registry override selected three previously published GHCR digests. Deployment manually verified their signatures with `security/cosign.pub`, pulled them and waited for Compose startup. The verification script accepted any registry reference ending in a SHA256 digest, and the deployment script had no release record, schema gate, rollback state or explicit readiness and proxy checks.

The new workflow keeps the existing runtime architecture and resource controls. Deployment preparation is automated. A target host and its credentials are provisioned separately, and the actual host rollout is an operator action.

## Workflow architecture

| Workflow | Trigger | Required execution |
| --- | --- | --- |
| [Application CI](../.github/workflows/ci.yml) | Push to `main`, pull request targeting `main`, or release workflow call | Parallel backend and frontend jobs with separate npm caches, `npm ci`, lint, formatting, tests and high-severity npm audit gates. Frontend also checks TypeScript and builds production assets. |
| [Container CI](../.github/workflows/container-ci.yml) | Push to `main` or pull request targeting `main` | Parallel source/Compose policy and AMD64 stack jobs. Builds all three images, starts an isolated stack, then scans each image. Optional source SARIF upload is limited to trusted pushes to `main`. |
| [Release](../.github/workflows/release.yml) | Manual dispatch on protected `main`, with stable SemVer input and explicit opt-in | Source and application gates, three candidate jobs, AMD64 smoke tests by exact digest, independent signing approval, key verification, digest signatures, verification, alias promotion and release-record upload. |
| [Deployment preparation](../.github/workflows/deploy.yml) | Manual dispatch on protected `main` with a successful release run ID | Independent `production` approval, release-run and artifact checks, signature verification and handoff artifact. The job deliberately creates no GitHub deployment record. |

```mermaid
flowchart TD
    P["Pull request or push to main"] --> A["Node.js application checks"]
    P --> C["Compose policy and source scans"]
    P --> D["AMD64 builds, smoke and runtime scans"]
    C --> S["Optional SARIF upload on main"]
    R["Manual release on protected main"] --> V["Validate SemVer, environment rules and source"]
    V --> E["Run reusable application CI"]
    E --> F["Build three candidate indexes"]
    F --> G["Validate attestations and scan every platform digest"]
    G --> H["Exercise exact AMD64 candidates"]
    H --> I["Independent signing approval"]
    I --> J["Sign and verify three digests"]
    J --> K["Promote aliases and publish release record"]
```

```mermaid
flowchart LR
    A["Successful release run"] --> B["Manual production handoff request"]
    B --> C["Independent production approval"]
    C --> D["Validate run and verify signed digests"]
    D --> E["Handoff artifact"]
    E --> F["Operator confirms database and schema readiness"]
    F --> G["Host validates trust, verifies, pulls and starts"]
    G --> H["API, proxy, scanner and worker checks"]
    H --> I["Record current and previous digests"]
```

### Container isolation and runner usage

Container CI uses the normal Compose definitions with a test-only override. The API, proxy, worker and Neon HTTP protocol fixture run on internal networks. The fixture answers readiness and empty outbox polling queries. It exercises the real worker loop and HTTP client without reaching Neon. The worker uses mock email and object storage. Only the scanner has egress for signature updates. Smoke tests check liveness, DB readiness, the built SPA, a proxied API response, worker polling and SIGTERM handling, ClamAV TCP PING, a harmless payload and EICAR detection. Docker inspection and PID 1 checks confirm numeric non-root users, read-only roots, dropped capabilities, no-new-privileges and resource limits.

Regular checks use standard AMD64 hosted runners and skip cross-platform release work. The release runs the backend and frontend multi-platform builds using QEMU for ARM64, and the scanner build remains AMD64. The release smoke job uses native AMD64 in GitHub, with ARM64 backend and frontend built, attested and scanned independently. The source and runtime security jobs retain separate failure evidence. App jobs cache npm downloads separately. BuildKit cache scopes are split by build mode, image and platform. PR jobs can restore trusted main caches but write no BuildKit caches. The existing Alpine upgrade layers still resolve packages from upstream repositories on cache misses. Digests and attestations make released artifacts reproducibly selectable, while rebuilds can produce different bytes. Workflow concurrency cancels stale CI runs and serializes releases and production handoffs. GitHub concurrency can replace an older pending run when a newer run is queued.

### Permissions and artifact integrity

PRs use `pull_request`, read-only repository access, synthetic configuration and GitHub-hosted runners. They receive no production secrets, package write token or deployment access. Checkout does not persist Git credentials. Repository/admin settings must also keep fork write tokens and fork secrets disabled. Release/deploy inputs enter Bash as environment variables and are validated, including stable SemVer and numeric run IDs. Release steps assign package writes exclusively to candidate publication and signing/promotion. Source SARIF has a separate write-enabled job. Build, emulation and SBOM generator images are pinned by digest. Third-party actions use full SHAs resolved against the upstream version tags. Trivy 0.76.2 is fetched as an official release asset and checked against a SHA256 pinned in the installer.

Candidate actions upload reports and a digest only after their platform policies pass. The signer and smoke job accept current-attempt artifacts from the same release run. Deployment accepts the immutable artifact from a completed, successful run of the intended release workflow from this repository's `main`. The download action checks the archive digest. Cosign independently binds each image's digest to its role, version, source commit and run ID. BuildKit SBOM and provenance attestations are stored in the signed OCI index, and each platform receives a separate CycloneDX SBOM and Trivy JSON. BuildKit provenance records build metadata. The keyed Cosign signature establishes release approval.

## Vulnerability policy and findings

| Finding | Gate |
| --- | --- |
| HIGH or CRITICAL vulnerabilities in OS or application packages | Block whether or not a fix is available. Scan npm lockfiles including dev dependencies and each runnable image manifest. npm audit provides an independent advisory check for application dependencies. |
| HIGH or CRITICAL failed configuration checks | Block. Trivy checks all three Dockerfiles, and explicit Compose policy checks enforce runtime hardening. |
| Detected secrets | Block at any severity. Scan image files and image configuration. Remove secret matches, code excerpts and raw image environment/history before retaining JSON and converting to SARIF. |
| Medium and low findings | Retain in reports for review and remediation. |
| Scan errors, malformed reports, absent release attestations or unmatched architecture | Block release. |

There is no ignore list or automated exception mechanism. To request an exception, propose a separate reviewed policy change that identifies the finding, affected package/version, platform and digest or source scope, justification and exposure evidence, compensating controls, expiration date, remediation plan and named security owner approval. Implement any approved exception narrowly and enforce its expiry. Rebuild, rescan and remove the exception after remediation.

| Finding | Existing image or source | Local result after changes |
| --- | --- | --- |
| CVE-2026-107494 and CVE-2026-124709 | Trivy 0.76.2 using the DB updated 6 December 2026 at 13:05 UTC found both HIGH in `libssl3t64` `3.5.9-1~deb13u1` on AMD64 and ARM64 in the existing backend 1.1.0 image. | Updated the pinned Debian 13 distroless runtime digest. Both rebuilt platforms contain the fixed Debian version `3.5.10-1~deb13u1` and neither CVE appeared. |
| Node's bundled OpenSSL | Node 24.23.0 reports bundled OpenSSL 3.5.9 separately from Debian. These two CVEs concern QUIC. | Both runtime architectures reported `process.features.quic === false`. DealFlow uses Express HTTP and no QUIC listener. Reassess bundled OpenSSL when updating Node or introducing QUIC. |
| CVE-2026-137197 | Trivy and npm audit flagged the existing backend and frontend `cross-spawn` overrides at 7.1.0. | Updated both overrides and locks to 7.1.1. No HIGH or CRITICAL npm audit findings remain in the local snapshot. |
| Remaining lower-severity findings | Current scans retain lower-severity Debian findings in glibc, GCC runtime packages and OpenSSL. | OpenSSL examples are CVE-2026-95690 (MEDIUM) and CVE-2026-121481 (LOW), with no fixed version reported by this scan. Source audit retains LOW CVE-2026-141514 in `minimatch`. Trivy's LOW Dockerfile HEALTHCHECK notices are retained. The API health check is supplied by Compose and ClamAV inherits its image health check. Frontend responses are checked by smoke tests. |

References for the two OpenSSL findings and fixes are the [OpenSSL vendor advisories](https://www.openssl-library.org/news/vulnerabilities/), [Debian CVE-2026-107494](https://security-tracker.debian.org/tracker/CVE-2026-107494) and [Debian CVE-2026-124709](https://security-tracker.debian.org/tracker/CVE-2026-124709).

JSON, source SARIF and build evidence are retained for 30 days. The successful release record is retained for up to 90 days, subject to repository limits. Archive release evidence and approved handoffs before they expire, and retain every deployed and rollback index, child manifest, attestation and signature in GHCR. Treat private artifacts and maximum-mode provenance as repository-sensitive. Package maintainers should clean failed `candidate-*` tags only after verifying that pruning cannot delete commits or artifacts still referenced by approved versions.

## Signing and trust

The recommended initial model is the existing encrypted Cosign key with two `release-signing` environment secrets and the committed public key. An independent reviewer approves signing after inspecting scans and smoke results. The signer checks the derived public key against `security/cosign.pub`, signs each index once, including a single shared backend/worker index, and verifies all three signatures before promotion. It uses pinned Cosign v3.1.6 and a checked-in empty-service signing configuration, which excludes Rekor, Fulcio, OIDC and public timestamping. Verification requires the supplied key, digest and signed claims and deliberately skips Rekor verification. Compromise of the signing key or its use on a compromised runner can forge releases, and this model has no independent public transparency history.

Public OIDC keyless signing would remove the stored private key but could disclose private repository identity, certificate information and signing events through public services. It requires an explicit privacy decision and a different verifier trust policy. A private external KMS is preferable once available for non-exportable keys and access/audit controls. It requires service provisioning, a constrained runner identity and a separately reviewed key migration. The existing public key has not been replaced.

For planned rotation, pause releases, generate or provision the new key in the approved key store, verify its fingerprint out of band and submit a CODEOWNER-reviewed trust-anchor and workflow update. Test that the new key succeeds and the withdrawn key fails in an isolated registry. Coordinate signing environment secret replacement, the host's independently configured public-key hash and the first new signed release. Keep a compatible rollback release signed under the active key. For suspected compromise, disable signing and handoffs, remove the old secrets, inventory affected releases and timestamps, quarantine affected tags/digests, revoke the old key by removing it from verifier trust, then review and sign clean builds under the new key. Deleting a GHCR tag alone cannot revoke an already downloaded signature.

## One-time GitHub setup

These settings were not remotely inspected or changed.

1. Protect `main` with required pull requests, code-owner reviews, stale approval dismissal and restricted bypasses, direct pushes, force pushes and deletion. After the first CI run, require `Backend CI`, `Frontend CI`, `Source and infrastructure security` and `Container build and smoke`. Use the check names GitHub actually reports. Add an independent maintainer or ownership team where needed. Restrict changes to workflow, trust, deployment and migration files through CODEOWNERS. Limit Actions to approved actions and full-length pins when supported. Keep the default token read-only.
2. Keep the three GHCR packages private. In each package, add DealFlow under **Manage Actions access** and grant the repository write access so release jobs can publish with their job-scoped `GITHUB_TOKEN`. Smoke and handoff jobs request read only. Restrict package writers and retain old approved images. The release procedure dispatches from protected `main` and uses container tags. If you also create Git version tags for bookkeeping, protect their creation/update/deletion with a tag ruleset.
3. Create `release-signing` and `production` environments. Permit only `main`, configure independent required reviewers, prevent self-review and disable administrator bypass. The workflows check the reviewer rule using the API. Confirm the repository plan offers required reviewers for your private repository. Keep opt-ins disabled if that protection is unavailable. Neither environment uses custom deployment protection apps or creates a deployment record.
4. Configure the entries below. For a private repository, enable GitHub Code Security before setting the optional SARIF variable.

| Name | Location | Value or purpose |
| --- | --- | --- |
| `RELEASES_ENABLED` | Repository Actions variable | Set to `true` after package ACLs, reviewers and signing configuration are approved. Allows candidate publication after checks. |
| `SIGNING_ENABLED` | `release-signing` environment variable | Set to `true` after confirming the trust anchor and private signing decision. |
| `COSIGN_PRIVATE_KEY` | `release-signing` environment secret | Full encrypted key matching the existing public key. Enter via a secure operator session. |
| `COSIGN_PASSWORD` | `release-signing` environment secret | Private key passphrase. |
| `DEPLOY_PREPARATION_ENABLED` | `production` environment variable | Set to `true` after configuring approval rules. |
| `CODE_SCANNING_ENABLED` | Optional repository Actions variable | Set to `true` to send source SARIF from pushes to main when Code Security is available. JSON and SARIF artifacts are independent of this toggle. |

GitHub references cover [environment reviewer availability](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments), [environments without deployment records](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/deploy-to-environment), [GHCR Actions permissions](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility) and [private-repository SARIF uploads](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/integrate-with-existing-tools/upload-sarif-file).

## Release and monitor

1. Merge the reviewed release commit into protected `main` and check its required status checks.
2. In **Actions → DealFlow Release → Run workflow**, select `main` and supply an unused stable version such as `1.1.1`. The CLI equivalent is `gh workflow run release.yml --ref main -f version=1.1.1`.
3. Open the run, or run `gh run list --workflow release.yml --branch main --limit 5` and then `gh run watch RUN_ID --exit-status`. Each image has its own build and architecture scan reports under **Artifacts**.
4. After the exact-digest smoke job succeeds, an independent reviewer inspects the reports and approves `release-signing`. Check for a successful workflow and download `approved-release-N`, where `N` is the run attempt. The manifest inside is the deployment input. The workflow adds `VERSION` and `sha-COMMIT` tags for discovery and records the actual OCI index digests.
5. For a failed run, inspect logs and artifacts and correct the cause. Dispatch a fresh run or rerun **all** jobs so the signer consumes evidence from the current attempt. Each commit SHA alias is reserved for one image set. A partial promotion can leave aliases behind because GHCR does not provide an atomic transaction across three packages. Never retag to bypass a collision. Reconcile package state against the failed run, then release a reviewed new commit and version if needed.

## Deployment and migration runbook

1. In **Actions → DealFlow Deployment Preparation**, dispatch on `main` with the successful release run ID. An independent reviewer approves `production`. Download the resulting `production-handoff-N`. It records the verified release, and no server or database is contacted by this workflow.
2. Provision an AMD64 Linux Compose host, Docker Engine and Compose with `!reset`, `config --no-env-resolution`, and `--wait` support, Cosign v3.1.6, Git, jq, OpenSSL, curl and util-linux flock. Provide adequate memory for the ClamAV engine and database reload. Put HTTPS ingress in front of loopback Nginx, restrict host access and configure production Arcjet trusted proxies. Authenticate Docker/Cosign to GHCR with a scoped package-read credential held on the host. Populate `backend/.env` from the host secret store with plain `KEY=VALUE` records and restrictive permissions. Keep Neon, R2, Resend, Arcjet, JWT and MFA material out of GitHub release/deploy jobs.
3. In an operator-owned checkout at the exact signed commit, compare the handoff with the approved run. Independently validate the trusted key's SHA256 against the approved key in protected source. Verify the record before schema work with `scripts/verify-images.sh /secure/path/release.json`.
4. Review the migration diff from the currently deployed commit. Test migrations on a disposable Neon branch or restored staging copy. Confirm backup/PITR, RPO, permissions, lock duration, compatibility with live API and worker, and the operator responsible. Run expand migrations first under a separate migration role. Delay destructive contract migrations until the old release is retired. For incompatible changes, schedule downtime, stop writes and drain or stop the worker before applying DDL. Keep the migration and rollout under the same change window so a second operator cannot apply a conflicting schema change. From the approved checkout and an isolated migration executor, use `npm ci` in `backend` and run `DATABASE_URL="$MIGRATION_DATABASE_URL" npm run db:migrate` with the separately provisioned migration credential. Confirm the migration succeeded and verify compatible readiness before approving the commit. This approval is also required for releases with no schema changes.
5. On the host, configure the state directory and approved key hash through operator-controlled configuration. Use the same Compose project name and state directory for every rollout of the same stack. Run:

```bash
export DEALFLOW_DEPLOY_STATE_DIR=/var/lib/dealflow/deploy
export DEALFLOW_COMPOSE_PROJECT=dealflow
export DEALFLOW_SCHEMA_APPROVED_COMMIT=<approved-40-character-release-commit>
export DEALFLOW_TRUSTED_KEY_SHA256=<independently-approved-public-key-file-sha256>
scripts/deploy.sh /secure/path/release.json
```

The deploy script serializes host operations with flock. It snapshots and validates the input, verifies its signatures, checks the release checkout and migration approval, resolves and validates Compose once, explicitly pulls the pinned references and starts from the local digest cache. Startup waits for Compose health, then checks the API, database readiness, proxy, SPA and worker heartbeat. ClamAV readiness is enforced by Compose. A failed rollout leaves `pending.json` for diagnosis. A healthy rollout updates `current.json` and saves the previous healthy record in `previous.json` when the selected release changes. Keep the state directory private and durable. No automatic application or database rollback occurs.

### Rollback

1. For a failed rollout, select the last healthy `current.json`. To reverse a completed rollout, select `previous.json`. Make a secure copy before the next rollout updates state. Select an archived approved handoff if restoring to a new host.
2. Review the selected release against the current schema, outbox event compatibility and recorded deployment configuration. Obtain an independent production approval for the rollback. If the schema is incompatible, coordinate an outage and a separately authorized Neon restore or forward fix. Application rollback cannot undo a migration, sent email or external storage side effect.
3. Use a clean checkout of the selected record's commit and the same Compose project. Re-verify against the active trust anchor, explicitly approve that commit for the database state, and run the same deploy script. Confirm readiness and worker health. The host rejects a checkout containing a key that differs from the operator-approved fingerprint. To roll back across a key revocation, rebuild a reviewed compatible release and sign with the active key.
4. Legacy hand-signed images lack the required role/version/commit/run claims and the earlier backend digest still carries the two HIGH OpenSSL findings. Establish an approved pipeline release as the baseline before relying on this rollback path.

## Validation and readiness

| Area | Local result |
| --- | --- |
| Application | Clean `npm ci`, backend/frontend lint and formatting passed. Backend 232/232 tests passed with the existing single worker. Frontend type checks, 134/134 tests and production build passed. Test setup now pins the synthetic frontend URL so a developer's ignored environment file cannot change mock links. |
| Workflow and shell | actionlint, ShellCheck and `git diff --check` passed. Base, registry and scanner Compose rendered successfully. |
| Containers | Built backend and frontend on AMD64 and ARM64 plus AMD64 ClamAV. Local smoke stacks passed for both application architectures on an ARM64 Docker Desktop host using AMD64 emulation where necessary. |
| Security | Trivy source, all five local image scans and npm audit passed the severity policy after remediation. SARIF generated. The legacy backend CVEs were reproduced from local image data on both architectures. |
| Supply chain | All three candidate images were built and published to an isolated loopback registry for testing. All five child manifests were scanned by digest and checked for BuildKit SPDX and SLSA attestations. CycloneDX generation, signing, verification and alias promotion preserved the index digests. |
| Verification and failure gates | Real Cosign with disposable keys and local registry accepted the trusted signatures and rejected unsigned content, wrong key and mismatched signed fields. Test invocations also rejected mutable tags, missing Cosign, wrong host trust anchor, wrong checkout, missing migration approval and missing deploy configuration before a pull or startup. Synthetic HIGH vulnerability, secret and misconfiguration findings and malformed scan output failed the policy. A fake token and disposable private key were detected, with matching values absent from JSON and SARIF. The environment rule check rejected missing reviewers and self-review. |
| External verification | GitHub-hosted execution, private GHCR credentials and package ACLs, SARIF upload, environment rules, a staging/production host and live integrations require an authorized remote trial. No production service was accessed for validation. |

The pipeline is ready for its first protected GitHub run after the repository controls and signing opt-ins are configured. Production rollout remains pending a provisioned host, production configuration, migration/backup rehearsal, first approved release and a successful staging rollout and rollback rehearsal. The local Neon fixture covers container wiring and readiness, while staging must validate real Neon, R2, Resend, Arcjet, TLS ingress and operational recovery.
