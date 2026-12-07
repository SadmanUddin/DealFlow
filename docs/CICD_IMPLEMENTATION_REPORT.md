# DealFlow CI/CD implementation report

Pipeline validated locally on 6 December 2026. GitHub configuration and the first signed container release were verified on 7 December 2026.

## Starting point and scope

The repository had one GitHub Actions workflow. Separate Node.js 24 jobs installed locked dependencies and ran backend lint, formatting and single-worker tests, and frontend lint, formatting, type checks, tests and build. The local Compose stack ran the Express API, an outbox worker from the same backend image, the Vite site behind Nginx and a hardened ClamAV container. The registry override selected three previously published GHCR digests. Deployment manually verified their signatures with `security/cosign.pub`, pulled them and waited for Compose startup. The verification script accepted any registry reference ending in a SHA256 digest, and the deployment script had no release record, schema gate, rollback state or explicit readiness and proxy checks.

The new workflow keeps the existing runtime architecture and resource controls. Deployment preparation is automated. A target host and its credentials are provisioned separately, and the actual host rollout is an operator action.

## Workflow architecture

| Workflow | Trigger | Required execution |
| --- | --- | --- |
| [Application CI](../.github/workflows/ci.yml) | Push to `main`, pull request targeting `main`, or release workflow call | Parallel backend and frontend jobs with separate npm caches, `npm ci`, lint, formatting, tests and high-severity npm audit gates. Frontend also checks TypeScript and builds production assets. |
| [Container CI](../.github/workflows/container-ci.yml) | Push to `main` or pull request targeting `main` | Parallel source/Compose policy and AMD64 stack jobs. Builds all three images, starts an isolated stack, then scans each image. Optional source SARIF upload is limited to trusted pushes to `main`. |
| [Release](../.github/workflows/release.yml) | Manual dispatch on protected `main`, with stable SemVer input and explicit opt-in | Source and application gates, three candidate jobs, AMD64 smoke tests by exact digest, required signing review, key verification, digest signatures, verification, alias promotion and release-record upload. |
| [Deployment preparation](../.github/workflows/deploy.yml) | Manual dispatch on protected `main` with a successful release run ID | Required `production` review, release-run and artifact checks, signature verification and handoff artifact. The job deliberately creates no GitHub deployment record. |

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
    H --> I["Required signing review"]
    I --> J["Sign and verify three digests"]
    J --> K["Promote aliases and publish release record"]
```

```mermaid
flowchart LR
    A["Successful release run"] --> B["Manual production handoff request"]
    B --> C["Required production review"]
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

JSON, source SARIF and build evidence are retained for 30 days. The successful release record is retained for up to 90 days, subject to repository limits. DealFlow is public, so signed-in GitHub users can retrieve its Actions logs and artifacts. They can see scan results, SBOMs and release digest records. Limit build inputs and retained evidence to data appropriate for a public repository. Private GHCR indexes contain the BuildKit attestations. Archive release evidence and approved handoffs before they expire, and retain every deployed and rollback index, child manifest, attestation and signature in GHCR. Package maintainers should clean failed `candidate-*` tags only after verifying that pruning cannot delete commits or artifacts still referenced by approved versions. [GitHub artifact access](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)

## Signing and trust

The signing model uses the existing encrypted Cosign key, two `release-signing` environment secrets and the committed public key. The required reviewer inspects the scans and exact-digest smoke results before approving. The signer checks the derived public key against `security/cosign.pub`, signs each index once, including a single shared backend/worker index, and verifies all three signatures before promotion. It uses pinned Cosign v3.1.6 and checked-in private signing configuration, which excludes Rekor, Fulcio, OIDC and public timestamping. Verification always requires the supplied key, digest and signed claims and deliberately skips Rekor verification.

Storing the encrypted key and its passphrase in the same environment protects a copy of the key file in isolation. An approved signing process can read both values. Compromise of that process, a privileged runner step, or the sole owner's GitHub account can enable unauthorized signatures. Keep signing and production credentials separate and protect the owner account with phishing-resistant MFA. A private external KMS with a non-exportable key, tightly scoped workload identity, signing audit logs and a separate reviewer reduces these risks. The current model has no independent public transparency history.

Public OIDC keyless signing would remove the stored private key but could disclose private repository identity, certificate information and signing events through public services. It requires an explicit privacy decision and a different verifier trust policy. A private external KMS is preferable once available for non-exportable keys and access/audit controls. It requires service provisioning, a constrained runner identity and a separately reviewed key migration. The existing public key has not been replaced.

For planned rotation, pause releases, generate or provision the new key in the approved key store, verify its fingerprint out of band and submit a CODEOWNER-reviewed trust-anchor and workflow update. Test that the new key succeeds and the withdrawn key fails in an isolated registry. Coordinate signing environment secret replacement, the host's independently configured public-key hash and the first new signed release. Keep a compatible rollback release signed under the active key. For suspected compromise, disable signing and handoffs, remove the old secrets, inventory affected releases and timestamps, quarantine affected tags/digests, revoke the old key by removing it from verifier trust, then review and sign clean builds under the new key. Deleting a GHCR tag alone cannot revoke an already downloaded signature.

## GitHub configuration and first-release status

GitHub reported that local and remote `main` matched at `11f37d31c20674a344cd64ec260958eed459e5cd`. The [application CI run](https://github.com/SadmanUddin/DealFlow/actions/runs/47714657046) and [container CI run](https://github.com/SadmanUddin/DealFlow/actions/runs/47714656982) completed successfully, including source SARIF upload. `main` initially had no protection. The [active ruleset](https://github.com/SadmanUddin/DealFlow/rules/28956445) requires pull requests, resolved review threads and an up-to-date branch with `Backend CI`, `Frontend CI`, `Source and infrastructure security` and `Container build and smoke` from the GitHub Actions app. It blocks force pushes and deletion and has no bypass actors. It requires zero approving PR reviews because there is one collaborator. The repository token defaults to read-only, Actions cannot approve PRs and workflows from all external fork contributors now require approval before running.

The repository is public on GitHub Free, which supports the required environment reviewers used here. Both `release-signing` and `production` allow exactly the `main` branch and disable administrator bypass. Both require the sole repository owner to approve pending jobs. GitHub allows that owner to approve a run they dispatched. This is a manual owner approval and provides no independent review. The workflows default to requiring reviewers with self-review prevention. The explicit `owner` approval mode requires the repository owner to be the only configured reviewer. Both modes check the exact branch rule and administrator bypass setting. Once a second reviewer is available, configure the reviewer and prevent self-review, then select `independent` mode. The production environment is separate and has no secrets. Neither job creates a deployment record or uses a custom protection app. [GitHub environment protection](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)

The GitHub API confirmed that `dealflow-backend`, `dealflow-frontend` and `dealflow-clamav` are private. The owner confirmed **Write** access for `SadmanUddin/DealFlow` under **Manage Actions access** on each. Release #1 exercised that access by publishing candidates, signatures and approved image tags with the job-scoped `GITHUB_TOKEN`. Only candidate and signing jobs request package writes. Smoke and handoff jobs request read access. Review outside contributor changes before approving a fork run, especially permission and workflow changes. GitHub cautions that forks of a public repository granted access to private packages may be able to access those packages. Keep package roles limited and retain approved versions and signatures. [GHCR Actions permissions and fork access](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)

| Name | Location | Value or purpose |
| --- | --- | --- |
| `RELEASES_ENABLED` | Repository Actions variable | `true`. Enabled after the Release #1 preflight passed. |
| `SIGNING_ENABLED` | `release-signing` environment variable | `true`. Enabled after the signing prerequisites were verified. |
| `COSIGN_PRIVATE_KEY` | `release-signing` environment secret | Name confirmed by the GitHub API. |
| `COSIGN_PASSWORD` | `release-signing` environment secret | Name confirmed by the GitHub API. |
| `DEPLOY_PREPARATION_ENABLED` | `production` environment variable | `false`. Enable separately after a successful release and production handoff prerequisites are verified. |
| `CODE_SCANNING_ENABLED` | Repository Actions variable | Existing `true` preserved. GitHub verified source SARIF upload on a push to `main`. |
| `ENVIRONMENT_APPROVAL_MODE` | Repository Actions variable | `owner`. The owner approved Release #1 in a separate GitHub Actions review. |

The `signing/` directory was confirmed ignored and neither the private key nor the passphrase was tracked. The private key file has permissions `0600` and an encrypted Cosign header. The local public key matches `security/cosign.pub`. During provisioning, derive the public key from the encrypted private key using the existing passphrase, compare its DER SHA256 to the committed trust anchor and upload only after a match. Read the passphrase with hidden terminal input and pipe it directly to `gh secret set`. Use a file redirect for the encrypted key and keep both secrets confined to `release-signing`.

The release-environment fix merged through branch protection in PR #18. GitHub recorded a successful automatic Vercel deployment to the owner's testing environment after the merge. The owner authorized that deployment. The container release used a separate manual dispatch, and GitHub reported zero deployment-preparation runs. [Release-environment fix](https://github.com/SadmanUddin/DealFlow/pull/18)

## Release 1.1.1 verification

DealFlow Release #1 completed successfully on its first attempt at 18:38 UTC on 7 December 2026. GitHub recorded the manual `release-signing` approval by `SadmanUddin` and reported success for all eight jobs. The source commit was `5ed60ebf49cd283037a5c9cc43b4d8c7d42a6299` on protected `main`. Application CI, Container CI and SARIF had already passed on that exact commit before dispatch. [Release run](https://github.com/SadmanUddin/DealFlow/actions/runs/47890512813) · [Application CI](https://github.com/SadmanUddin/DealFlow/actions/runs/47890041441) · [Container CI](https://github.com/SadmanUddin/DealFlow/actions/runs/47890041359)

All three packages reported private visibility and rejected anonymous pull token requests. For each `ghcr.io/sadmanuddin` image below, authenticated registry lookups resolved both `1.1.1` and `sha-5ed60ebf49cd283037a5c9cc43b4d8c7d42a6299` to the exact OCI index in its build metadata, scan artifacts and `release.json`. The smoke job exercised those exact indexes on AMD64. The worker uses the backend digest. Previous version and signature tags were still present.

| Image | Runnable platforms | Approved OCI index |
| --- | --- | --- |
| `dealflow-backend` | `linux/amd64`, `linux/arm64` | `sha256:ce9641f65e9bb2607a9de8771344f40f86c72f459d673e51a7a5a79543789f45` |
| `dealflow-frontend` | `linux/amd64`, `linux/arm64` | `sha256:ea6387deaa6522e942d2cbf3a245ffeb218f0f5e6af24a122a9e557d0dc406b9` |
| `dealflow-clamav` | `linux/amd64` | `sha256:5288020130f4062c61f5d0522ff77e2878b6c8a178eac393c24ef6fdc25d4a95` |

The release source scan reported two LOW findings. Both backend child manifests reported 30 MEDIUM and 14 LOW findings each. Neither frontend platform nor the ClamAV child manifest reported a vulnerability. The source and five image reports contained zero HIGH or CRITICAL vulnerabilities, zero detected secrets and zero HIGH or CRITICAL configuration failures. Both npm audits reported one LOW finding each. The unchanged security gate accepted all reports. Each image report identified the same child digest and platform published in the approved index. [Release scan and SBOM artifacts](https://github.com/SadmanUddin/DealFlow/actions/runs/47890512813#artifacts)

Authenticated GHCR reads verified the SHA256 of each OCI index, attestation manifest and in-toto SBOM and provenance payload. Each platform has an SPDX 2.3 SBOM, a SLSA v1 BuildKit provenance statement and a CycloneDX Actions artifact. The SPDX and provenance statement subjects identify the exact platform child digest. The BuildKit statements record dependencies and a build type and have an empty `builder.id`. The Cosign signatures bind the statements through the signed OCI index, and the GitHub run provides the observed workflow identity.

The first attempt's `approved-release-1` ZIP SHA256 matched GitHub's recorded `63fad154a361edfcda10e6e04f41232fee1f8cb396cb71b791160a0f6bf6f45a`. The archive contains only `release.json`, with SHA256 `b54524c60719782047870d406da6420d9256675c45592e583a89a93a7b9cda2b`. The record passed the schema check and matched the run ID, source commit, version and all candidate and promoted digests. GitHub shows that the approved artifact expires on 7 March 2027 and the candidate scan and SBOM artifacts on 6 January 2027. [Approved release artifact](https://github.com/SadmanUddin/DealFlow/actions/runs/47890512813/artifacts/16092376689)

Cosign v3.1.6 and `scripts/verify-images.sh` independently verified all three signatures against `security/cosign.pub` from the exact release commit. The public key's PEM SHA256 is `391ca511d0ab929c40b31fa65da7d0f266898c62c1c468a003621133e90c0ec7`. Each signature matched the digest, image role, release version, source commit and run ID. GHCR returned one keyed Sigstore bundle for each image, with zero transparency log entries and zero timestamp entries. The script rejected a copy of the release record with an altered run ID. Verification used registry reads and did not start containers or run the production handoff.

## Release and monitor

1. Merge the reviewed release commit into protected `main` and verify all four required checks on that exact remote commit. Sync local `main`. Confirm the environment protections, signing secret names, trusted key match and GHCR repository access. Check that the stable version and `sha-COMMIT` are unused across all three packages. Keep `DEPLOY_PREPARATION_ENABLED=false` for the container release. Turn on `RELEASES_ENABLED` and `SIGNING_ENABLED` only after preflight passes.
2. In **Actions → DealFlow Release → Run workflow**, select `main` and supply the unused stable version. The CLI equivalent is `gh workflow run release.yml --ref main -f version=VERSION`, with `VERSION` replaced by the chosen version.
3. Open the run, or run `gh run list --workflow release.yml --branch main --limit 5` and then `gh run watch RUN_ID --exit-status`. Each image has its own build and architecture scan reports under **Artifacts**.
4. After the exact-digest smoke job succeeds, the configured reviewer checks the source commit, version, application checks, Trivy and secret scan results across all five platforms, BuildKit attestation checks and the exact-digest smoke result. Use **Review deployments → release-signing → Approve and deploy** only after reviewing those results. For a successful workflow, download `approved-release-N`, where `N` is the run attempt. The record is the deployment input. The workflow adds `VERSION` and `sha-COMMIT` container tags and records the actual OCI index digests.
5. For a failed run, inspect logs and artifacts and correct the cause. Dispatch a fresh run or rerun **all** jobs so the signer consumes evidence from the current attempt. Each commit SHA alias is reserved for one image set. A partial promotion can leave aliases behind because GHCR does not provide an atomic transaction across three packages. Never retag to bypass a collision. Reconcile package state against the failed run, then release a reviewed new commit and version if needed.

### Verify an approved release without deploying

1. Use `gh run view RUN_ID --json conclusion,headSha,workflowName,event` to confirm a successful manual DealFlow Release on the intended commit. Download the ZIP archives for `approved-release-N` and all three `candidate-*-N` artifacts from that run and compare their SHA256 values with the GitHub API's artifact digests before extracting. Compare the release record's run ID, commit and version with the request. Validate its schema using `jq -e -f scripts/release-record.jq release.json` and compare each image digest with its current-attempt candidate `digest.txt`.
2. Authenticate the operator's Docker client to GHCR using existing package-read access. Confirm the visibility for all three packages. Inspect both tags with `docker buildx imagetools inspect IMAGE:TAG --format '{{.Manifest.Digest}}'`. Both must resolve to the corresponding signed index digest. Inspect each `IMAGE@sha256:DIGEST` with `--raw` and compare the platform and attestation descriptors with the candidate index. Require Linux AMD64 and ARM64 for backend and frontend and Linux AMD64 for ClamAV. For each platform match the child digest to the scan, confirm the CycloneDX evidence exists, and check that the BuildKit SPDX SBOM and SLSA provenance statements name the child digest as their subject. The worker uses the backend digest.
3. Check out the exact approved commit and confirm the trusted key fingerprint. Run `scripts/verify-images.sh /secure/path/release.json`. All three signature checks must succeed against `security/cosign.pub` and match the image role, release version, source commit and run ID. Archive the approved record and supporting evidence before artifact expiration.

## Deployment and migration runbook

1. Once production handoff prerequisites have been verified and the environment has been enabled separately, dispatch **Actions → DealFlow Deployment Preparation** on `main` with the successful release run ID. The configured production reviewer approves the handoff in a separate action. Download `production-handoff-N`. The workflow verifies the release and ends with the handoff artifact. Host and database changes require the following operator steps.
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
2. Review the selected release against the current schema, outbox event compatibility and recorded deployment configuration. Obtain production approval for the rollback and use an independent reviewer when one is available. If the schema is incompatible, coordinate an outage and a separately authorized Neon restore or forward fix. Application rollback cannot undo a migration, sent email or external storage side effect.
3. Use a clean checkout of the selected record's commit and the same Compose project. Re-verify against the active trust anchor, explicitly approve that commit for the database state, and run the same deploy script. Confirm readiness and worker health. The host rejects a checkout containing a key that differs from the operator-approved fingerprint. To roll back across a key revocation, rebuild a reviewed compatible release and sign with the active key.
4. Release `1.1.1` is the first verified pipeline baseline. Establish and retain a healthy staged deployment before relying on it for rollback. Legacy hand-signed images lack the required role, version, commit and run claims, and the earlier backend digest still carries the two HIGH OpenSSL findings.

## Validation and readiness

| Area | Local result |
| --- | --- |
| Application | Clean `npm ci`, backend/frontend lint and formatting passed. Backend 232/232 tests passed with the existing single worker. Frontend type checks, 134/134 tests and production build passed. Test setup now pins the synthetic frontend URL so a developer's ignored environment file cannot change mock links. |
| Workflow and shell | actionlint, ShellCheck and `git diff --check` passed. Base, registry and scanner Compose rendered successfully. |
| Containers | Built backend and frontend on AMD64 and ARM64 plus AMD64 ClamAV. Local smoke stacks passed for both application architectures on an ARM64 Docker Desktop host using AMD64 emulation where necessary. |
| Security | Trivy source, all five local image scans and npm audit passed the severity policy after remediation. SARIF generated. The legacy backend CVEs were reproduced from local image data on both architectures. |
| Supply chain | All three candidate images were built and published to an isolated loopback registry for testing. All five child manifests were scanned by digest and checked for BuildKit SPDX and SLSA attestations. CycloneDX generation, signing, verification and alias promotion preserved the index digests. |
| Verification and failure gates | Real Cosign with disposable keys and local registry accepted the trusted signatures and rejected unsigned content, wrong key and mismatched signed fields. Test invocations also rejected mutable tags, missing Cosign, wrong host trust anchor, wrong checkout, missing migration approval and missing deploy configuration before a pull or startup. Synthetic HIGH vulnerability, secret and misconfiguration findings and malformed scan output failed the policy. A fake token and disposable private key were detected, with matching values absent from JSON and SARIF. The environment rule check rejected missing reviewers and self-review. |
| External verification | Application CI, container CI and SARIF upload passed on the release commit. Release #1 completed with owner approval, private GHCR publication and immediate signature verification. Independent checks confirmed the approved artifact, all image tags and digests, architecture manifests, SBOMs, provenance and Cosign signatures. |

Release `1.1.1` is verified and available in private GHCR. Archive the approved record and supporting evidence before the GitHub retention deadlines. Production preparation remains disabled, and production readiness still requires a provisioned host, production configuration, migration and backup rehearsal, and staging rollout and rollback. Staging must validate real Neon, R2, Resend, Arcjet, TLS ingress and operational recovery.
