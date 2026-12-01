# Production deploy runbook

v0.3.1, 2026-11-16: **v0.3.1 принят владельцем 2026-11-16, тег v0.3.1 на 98b60193** (accepted by the owner in chat; no separate device report; annotated tag `v0.3.1` on `98b60193a16e26cf8d1943ecc387c1587bca2665`). `prod` was advanced by the manual fast-forward `git push origin 98b60193a16e26cf8d1943ecc387c1587bca2665:prod` (from `aa8d8f9a`) after the owner's confirmation in chat, because the range changes `.github/workflows` and `PROMOTE_TOKEN` is not set. [Deploy 43864927844](https://github.com/trafficolog/volleytime/actions/runs/43864927844) succeeded: the first Deploy over the OpenSSH/`scp -O` path of Task 27.2.1; image-bundle phase `smoke-passed 98b60193`, `previous-git-sha` `aa8d8f9a`. No migrations, no env or flag changes. [Evidence and checklists](../qa/2026-11-16-21-4-3-release-v0-3-1.md).

Current v0.3.0 acceptance, 2026-11-10: production `5ebac048e901f146408f5eb82f1add7f50de235a` (tag `v0.3.0`), [Deploy 42879578391](https://github.com/trafficolog/volleytime/actions/runs/42879578391) succeeded (verified → loaded → backed-up → migrated 0032–0039 → activated → smoke-passed). [Promote 42879445277](https://github.com/trafficolog/volleytime/actions/runs/42879445277) refused before any push (range changes `.github/workflows`, `PROMOTE_TOKEN` not set); `prod` was advanced by the manual `git push origin 5ebac048:prod` after an ancestry check, confirmed by the owner. `COLLECTIONS_ENABLED` was enabled on 2026-11-10 with the owner's confirmation: [Promote 42890770428](https://github.com/trafficolog/volleytime/actions/runs/42890770428) advanced `prod` to `aa8d8f9a` (docs-only range) and [Deploy 42890800801](https://github.com/trafficolog/volleytime/actions/runs/42890800801) reached `smoke-passed`. [Evidence](../qa/2026-11-10-21-3-1-release-v0-3-0.md). The v0.2.0 entry below is history.

Previous v0.2.0 acceptance, 2026-10-27: production `6143f4256b9da555a90249aeb7de2ccac022521e` (tag `v0.2.0`), [Deploy 40355995553](https://github.com/trafficolog/volleytime/actions/runs/40355995553) succeeded (verified → loaded → backed-up → migrated → activated → smoke-passed; migrations 0021–0031) after [main CI 40349167990](https://github.com/trafficolog/volleytime/actions/runs/40349167990). Promote 40355567669 refused before any push (range changes `.github/workflows`, `PROMOTE_TOKEN` not set), so `prod` was advanced by the manual `git push origin 6143f42:prod` after an ancestry check, confirmed by the owner. Health `release=6143f42`; all new flags except `EVENT_SPLIT_PRICING_ENABLED` are off, the rollback guard rows are all `f` (application rollback to `b056806` allowed). Owner accepted the release; [evidence](../qa/2026-10-27-v0-2-0-production-release.md). Flags are enabled one at a time afterwards; enabling `EVENT_BALANCE_ENFORCED` needs an active root admin first. Earlier acceptances below are history.

History of earlier acceptances (R0.7 2026-10-06 / 2026-10-11 and 2026-09-30) is in the [archive](archive/2026-10-deploy-acceptance-history.md).

## Historical first-rollout checkpoint

Task 9.8.10 changes the workflow default to **image-bundle**: build on the Actions runner, transfer exact-SHA images and a verified Git bundle, then activate without building on the VPS. The first controlled rollout passed on SHA `64f18506b03081bc7b9c065c8371cd3e62f10b30`; [production evidence](../qa/2026-09-30-r06-production-candidate.md) records CI, backup, runtime and synthetic smoke, **plus an open runtime npm dependency in the migrator container**. Until fixed and re-verified, that successful rollout does not satisfy the no-VPS-npm requirement or establish real Telegram/pilot acceptance or a generally proven future rollback. GHCR remains an explicit manual alternative. Historical local-build acceptance does not validate this new path.

The offline-runtime remediation invokes bundled `tsx` directly through Node in the migrator image. Runner packaging probes that final CLI with `docker run --rm --network none` before exporting the archive. The local isolated PostgreSQL migration smoke is recorded in the production-candidate evidence; updated reviewed CI and a controlled rollout without runtime downloads are still required before closing the offline-VPS acceptance.

## Provisioning or disaster-recovery prerequisites

The current production VPS, DNS and required GitHub Secrets are configured. For a replacement VPS or disaster recovery, provision Tasks 9.3.x, point DNS to it, restore the required secret names and configure the Telegram Mini App transport. The deploy workflow deliberately fails closed when required secrets are missing.

GHCR is not required by the active path. To diagnose whether the manual alternative is usable, probe it explicitly on the VPS:

```bash
docker pull ghcr.io/trafficolog/volleytime/web:latest
```

If the pull times out or the registry is unreachable, use `deployment_mode=image-bundle` after its release gates pass. A successful `latest` probe is diagnostic only; deployment uses immutable full SHA tags. The image-bundle path requires no outbound GitHub, GHCR or npm access from the VPS. Host Bash, Git, Docker/Compose, Python >=3.9, curl, flock and sufficient staging/import space are required.

## Dedicated GitHub Actions credentials

Automation uses its own Ed25519 key named `volleytime-github-actions`. Never upload the normal `volleytime` private key or the emergency `volleytime-recovery` private key to GitHub.

Generate the CI key locally without overwriting an existing file:

```powershell
$key = 'D:\ai\freelance\keys-vps\volleytime-github-actions'
if (Test-Path $key -PathType Leaf) { throw "$key already exists" }
ssh-keygen -t ed25519 -f $key -C 'github-actions@volleytime' -N '""'
```

Append only the public key to `/home/deploy/.ssh/authorized_keys`. Prefix the line with OpenSSH `restrict` so the CI credential cannot request forwarding, agent access, X11 or a PTY:

```text
restrict ssh-ed25519 PUBLIC_KEY github-actions@volleytime
```

Keep the `.ssh` directory mode `0700` and `authorized_keys` mode `0600`. Verify all three credentials independently with `BatchMode=yes`: `volleytime-github-actions`, `volleytime`, and `volleytime-recovery`. A failure of either human-controlled key blocks rollout.

Set repository Secrets without echoing their values. The workflow requires `VPS_HOST`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS` (pinned host key, [below](#pinned-vps-host-key-task-2721)), `DOMAIN`, `DB_PASSWORD`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `WEBHOOK_SECRET_PATH`, `WEBHOOK_SECRET_TOKEN`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `BOT_INTERNAL_SECRET`, and `WEB_URL`; image-bundle also requires `SMOKE_TG_ID` for the technical synthetic account and cleanup. `VPS_SSH_KEY` contains only the dedicated CI private key. Leave absent optional Sentry, S3 and external-healthcheck values unset.

Before rendering or uploading the production env, the workflow calls Telegram `getMe` and verifies that the normalized `TELEGRAM_BOT_USERNAME` belongs to `TELEGRAM_BOT_TOKEN`. A mismatch, network failure or malformed response stops the deployment without printing the token or tokenized Bot API URL. When rotating the bot token or username, update both secrets as one identity and let this guard pass before any VPS mutation.

Read back names and update timestamps, never values:

```bash
gh secret list --repo trafficolog/volleytime --json name,updatedAt
```

To rotate the CI credential, create a new dedicated key, add and test its restricted public-key line, replace only `VPS_SSH_KEY`, run a source-gated deployment, and then remove the old CI line. To revoke automation immediately, remove only the authorized-key line ending in `github-actions@volleytime` and delete the GitHub Secret `VPS_SSH_KEY`. Do not modify the `volleytime` or `volleytime-recovery` lines.

### Pinned VPS host key (Task 27.2.1)

Workflows connect to the VPS with the runner's OpenSSH client, not a third-party action. `scripts/configure-vps-ssh.sh` writes the CI key, a `vps` host alias for user `deploy`, and the repository secret `VPS_KNOWN_HOSTS` as the only known-hosts file, with `StrictHostKeyChecking yes`, `BatchMode yes` and no global known hosts. There is no trust on first use: a missing secret, a secret without an entry for `VPS_HOST`, or a different server key stops the run before any remote command (`Host key verification failed.`). Uploads use `scp -O` (the classic SCP protocol, as the former action used).

`VPS_KNOWN_HOSTS` holds one or more lines in OpenSSH `known_hosts` format, `HOST KEYTYPE BASE64`, where `HOST` is exactly the value of `VPS_HOST` (name or IP address; port 22). Hashed (`|1|…`) lines are accepted. Add every host key type the server offers, or at least the one the client negotiates (Ed25519 first). It is public data, but keep it as a secret so it cannot be changed without repository admin rights.

To obtain it, do not trust a network scan alone. Read the fingerprints on the VPS itself (provider console or an existing trusted SSH session):

```bash
for key in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -l -f "$key"; done
```

Then build the value from your workstation and compare the fingerprints with the ones printed on the VPS before using it:

```bash
ssh-keyscan -t ed25519,ecdsa,rsa VPS_HOST > vps_known_hosts
ssh-keygen -l -f vps_known_hosts
```

Alternatively take the server's line from your own `~/.ssh/known_hosts` if you have already verified it (`ssh-keygen -F VPS_HOST`). Store it as a repository secret (not an environment secret: the disk monitor runs outside `production`) without echoing it: `gh secret set VPS_KNOWN_HOSTS --repo trafficolog/volleytime < vps_known_hosts`.

Check that a wrong key is refused, without touching the server state:

```bash
ssh-keygen -q -t ed25519 -N '' -f wrong_host_key
printf 'VPS_HOST %s\n' "$(cut -d' ' -f1,2 wrong_host_key.pub)" > wrong_known_hosts
# expect: Host key verification failed.
ssh -o StrictHostKeyChecking=yes -o UserKnownHostsFile=wrong_known_hosts -o GlobalKnownHostsFile=/dev/null \
  -o BatchMode=yes -i KEY deploy@VPS_HOST true
```

Then confirm the real value with **Actions → VPS disk monitor → Run workflow** (read-only `df`). After a host key rotation or a VPS replacement, update `VPS_KNOWN_HOSTS` before the next Deploy; until then every VPS step fails closed.

## Branch promotion contract

The release path is `task branch → main → prod`: task branches are reviewed and merged into `main`, then a tested `main` revision is promoted to `prod` for production deployment. Do not develop directly in `prod`, and do not use a task branch as a production source.

The `prod` update must be a reviewed fast-forward from the selected `main` revision, after exact-head task CI, independent review and merge-tree/main CI verification. A push to `main` runs CI. A push to `prod` automatically starts image-bundle deployment; `workflow_dispatch` defaults to `image-bundle` or explicitly selects `ghcr`. `local-build` is no longer a production workflow option. Inspect any prior attempt before rerunning.

Before the fast-forward, require the **Runner image build-export-import** CI job to succeed for both the reviewed PR head and the exact selected `main` SHA. This job builds all three images, exports their real Docker archive, verifies/imports it and records disk/memory/image-store capacity in the job log and summary, without deployment secrets, VPS access or publication. A PR run alone does not validate a new merge SHA. Inspect the exact SHA and successful job conclusion; pending, cancelled, missing or failed results block promotion. Record the CI run URL and capacity evidence with the release. This promotion gate is an operator requirement; the deploy workflow does not query prior main CI or configure branch protection.

The runner uses a 12 GiB initial build floor and a separate measured archive/import reserve after packaging. If either capacity gate or the real build/export/import fails, retain the measured evidence and stop for redesign. Blind pruning to make a failing capacity gate pass is forbidden: no `docker system prune`, `docker image prune` or forced image removal on the runner or the VPS. The planned [release retention](#release-retention-and-disk-monitoring-task-9818), which always keeps the rollback targets, is the only automatic VPS cleanup. Local tests and local application builds do not substitute for this runner evidence; avoid local Docker export on the capacity-constrained Windows C: drive.

### Promote workflow (default path, Task 9.8.17)

Run **Actions → Promote to production** (or `gh workflow run promote.yml -f sha=<full main SHA>`). The workflow refuses a SHA outside `main` history, a SHA without a successful `CI` run for the `main` push (the run includes the image-bundle job), and a non-fast-forward `prod`. When `prod` already equals the SHA nothing happens; a same-SHA redeploy is not offered because the earlier attempt's `.deploy/incoming/<sha>` staging requires a manual audit first.

GitHub does not let `GITHUB_TOKEN` push a range that changes `.github/workflows/`, and its pushes do not start `on: push` workflows:

- With repository secret `PROMOTE_TOKEN` (fine-grained PAT for this repository: Contents and Workflows read/write) Promote pushes with it, and Deploy starts from the `prod` push.
- Without it Promote pushes with `GITHUB_TOKEN` and dispatches **Deploy** on `prod` (`deployment_mode=image-bundle`) after re-checking that `prod` still equals the SHA. A range that changes workflows fails before any push; perform the reviewed manual `git push origin <sha>:prod` instead. `PROMOTE_TOKEN` is **not set** in this repository: on 2026-10-26 Promote of v0.2.0 failed on the workflows range before the push, the manual `git push origin 6143f42:prod` was done per this runbook, and Deploy run 40355995553 then succeeded and ended in `smoke-passed`. Expect the same for any range that changes `.github/workflows`.

GitHub keeps one pending run per concurrency group: after three or more quick merges into `main` the middle SHA's CI may be cancelled and that SHA cannot be promoted; promote a newer SHA instead. Store `PROMOTE_TOKEN` as an environment secret of a dedicated `promote` environment (and add `environment: promote` to the Promote job) if you want to keep the Workflows-scoped token away from other workflows. Branch protection includes administrators: an emergency direct push to `main` requires temporarily relaxing protection with `gh api` and restoring it with `scripts/github/apply-branch-protection.sh --apply`.

Promote checks main CI only: exact-head PR CI and independent review remain the merge gate. The Deploy job runs in the `production` GitHub Environment; required reviewers configured there pause it until approval.

Every manual run must select `prod` in the GitHub **Branch** dropdown (or pass `--ref prod` through GitHub CLI). The workflow source gate rejects `main`, task branches, and tags before tests, image publication, production-secret handling, or VPS access.

## Telegram update transport

`PRODUCTION_BOT_MODE` is an optional GitHub repository variable with the allowlisted values `polling` or `webhook`. When it is unset, the production env renderer selects `polling`. This is the R0 pilot fallback for a hosting route where outbound Telegram IPv6 works but Telegram's IPv4-only webhook traffic does not reach the VPS.

Polling startup calls `deleteWebhook()` without `drop_pending_updates`, so Telegram pending updates remain available to `getUpdates`. Keep `NODE_OPTIONS=--dns-result-order=ipv6first` for the bot while Telegram IPv4 is unavailable. Verify the bot health response reports `mode=polling`, send a real update, and confirm it is handled once.

Set `PRODUCTION_BOT_MODE=webhook` only after a packet capture proves Telegram IPv4 traffic reaches the public VPS interface. The webhook server, Caddy route and secrets remain deployed so this switch does not require a code change. Polling is a transport fallback, not evidence that direct webhook ingress is fixed.

## Path A — image-bundle (new workflow default)

Before promotion, rerun the five repository gates with PostgreSQL, focused deployment contracts, shell/YAML checks and independent review. Before controlled deployment, recheck all three SSH keys, VPS health, disk capacity, old image availability, backup/manifest/pointer identity and absence of a running deployment. Historical free-space and health snapshots are not current evidence. If capacity fails, stop without blind Docker pruning; free space only through the [retention policy](#release-retention-and-disk-monitoring-task-9818) (dry run first).

A push to `prod`, or manual `deployment_mode=image-bundle` on `prod`, follows these stages:

1. Require exact `refs/heads/prod` and full lowercase 40-character SHA; pass CI tests/lint/typecheck.
2. On the runner, build `web`, `bot` and `migrator` for `linux/amd64` with `volleytime-SERVICE:FULL_SHA` tags and matching OCI revision labels. Production secrets are introduced after image packaging, never as build inputs.
3. Create `release.bundle`, `release-images.tar.gz` and allowlisted `release-images.meta`. Check remote capacity across staging, temporary SCP extraction and Docker storage, then transfer helpers and mode-0600 `.env.production` into mode-0700 `/opt/volleytime/.deploy/incoming/FULL_SHA/`. Existing SHA staging requires manual audit before rerun.
4. Under `.deploy/image-bundle.lock` (`flock`), verify clean tracked `prod`, exact bundle/fast-forward ancestry, healthy old web/bot/public identity and local old images. Verify archive size/hash/metadata/architecture/labels and import capacity, load images, then inspect their actual identity. Loading does not activate containers.
5. Recheck live identity, create and validate the private local `pg_dump`/gzip backup, snapshot old env, advance Git (or confirm candidate checkout already reached), and atomically install previous pointer, SHA manifest and candidate env.
6. Use the staged `compose-images-only.yml` override to remove build definitions and set `pull_policy: never` for app/migration services. Run migration with `run --rm --no-deps --pull never migrate`, then `up --no-build -d web bot`; keep PostgreSQL/Caddy running. Check both services, database and exact public HTTPS health. Compose must support `!reset` overrides (validated locally with v5.1.1); verify the installed VPS CLI before rollout.
7. Run bounded external exact-SHA synthetic initData/forged-signature smoke with smoke-account prepare and technical-session cleanup ([details](#path-a--image-bundle-new-workflow-default)), then `confirm-smoke FULL_SHA`. Only this confirmation records `smoke-passed`.

The activation command used by the workflow is:

```bash
cd /opt/volleytime
bash .deploy/incoming/FULL_SHA/scripts/deploy-image-bundle.sh deploy .deploy/incoming/FULL_SHA FULL_SHA
```

Transfer and activation each have a 30-minute command timeout (35-minute step bound), with separate 2-minute SSH connection bounds. External synthetic smoke has a five-minute timeout plus a 15-second prewait. A timeout or disconnected runner does not prove the remote process stopped.

**Smoke account and platform block (Tasks 9.10.4 and 22.1.4; owner decision 2026-11-19 «re-enable on each deploy»).** Root Admin blocking sets `users.is_active = false`, which refuses new sessions and every authenticated request (403 `user.blocked`). The smoke Telegram account (`SMOKE_TG_ID`, production user #4) must therefore be active when `scripts/smoke.mjs` signs in. Order inside the smoke step: `POST /api/internal/smoke/prepare` (header `x-internal-secret`, body `{telegramUserId}`) → Telegram sign-in → authenticated `/api/organizations` → forged-signature check → `POST /api/internal/smoke/cleanup`.

- **prepare** sets `is_active = true` only for the user with that Telegram id and only when it is the technical account: not a root admin, no `organization_members` row in any status, and named `Smoke check` (the name cleanup leaves). Any other blocked user stays blocked and prepare answers `{prepared:false, reason:'not_smoke_account'}`, which fails the smoke check `подготовка smoke-аккаунта` and skips sign-in. A missing user is `prepared:true, reason:'user_not_found'` (the first sign-in creates it); an active one is `already_active`. The response contains no secrets or personal data; nothing is written to the platform audit log.
- **cleanup** no longer touches `is_active`: it renames the account to `Smoke check` and deletes its sessions.
- Without `BOT_INTERNAL_SECRET` smoke logs the skip, does not prepare or clean up, and still attempts the sign-in; a blocked account then fails the sign-in check with HTTP 403. The Deploy workflow always provides the secret.
- The first Deploy after this change heals user #4, which cleanup left inactive before it: prepare re-enables it, sign-in succeeds, cleanup keeps it active.
- If someone deliberately blocks the smoke account in Root Admin, the next Deploy re-enables it; to retire the account unset `SMOKE_TG_ID` instead.

## Release retention and disk monitoring (Task 9.8.18)

Every image-bundle release leaves three images (`volleytime-web|bot|migrator:FULL_SHA`, about 1.3–2 GB together) and its staging `.deploy/incoming/FULL_SHA` (about 240 MB). On 2026-10-27 the 28 GB disk reached 93% after three deploys in a row; the manual cleanup kept current, previous, `v0.2.0` (`6143f42`) and `v0.1.7` (`b056806`).

**Policy.** After **Confirm synthetic smoke**, Deploy runs `deploy-image-bundle.sh prune-retained FULL_SHA` in its own step (**Prune retained releases over SSH**, `continue-on-error`, 10-minute bound). It takes `.deploy/image-bundle.lock` and acts only when the phase is `smoke-passed FULL_SHA`. The keep set is:

- the current release: `.env.images`, checkout HEAD and live healthy web/bot all equal FULL_SHA;
- the previous release: `.deploy/previous-git-sha` equal to `.env.images.previous` (the rollback target);
- the N most recent successful releases from `.deploy/release-history` (N from `.deploy/retain-releases`, default 3, allowed 1–99);
- pins from `.deploy/retain-pins`: one full 40-character SHA per line, `#` starts a comment (the VPS checkout has no tags, so pin a release tag by its SHA);
- every release whose image any container uses (running or stopped) and every release named in a `.deploy/.split-recovery.*` snapshot or a GHCR rollback snapshot `.deploy/ghcr-old-manifest-*`.

Only `volleytime-(web|bot|migrator):<SHA>` tags and `.deploy/incoming/<SHA>` directories outside the keep set whose SHA is an older ancestor of the current release are removed, with `docker image rm` (no `-f`). PostgreSQL, Caddy, GHCR images, `:latest`, untagged images, unknown SHAs, `ghcr-*` staging, backups, `.deploy/previous-env-*`, manifests and pointers are never touched; there is no `docker system prune` or `docker image prune`. If an image cannot be removed, its staging stays. GHCR images and `ghcr-*` staging are cleaned only by hand (accepted limitation, owner decision 2026-10-27). The log lists the keep set with reasons, every removal and the free space before and after.

**Fail-safe.** An unknown or unfinished phase, a disagreement between manifest, checkout and live runtime, a missing or mismatched previous pointer, a malformed history, pin file or N, an unreadable recovery or GHCR rollback snapshot, a history shorter than N, a Docker listing failure or a held lock removes nothing: the step prints `image-bundle prune: warning: …; nothing removed` and exits 0. The deploy is already successful; retention never changes that. When the step's `command_timeout` expires, the SSH session ends but the remote prune may keep running for a short time and still hold `.deploy/image-bundle.lock`; before a manual rerun or the next deploy, check with `lslocks` / `ps -ef | grep prune-retained` that it has finished.

**History.** `confirm-smoke` appends the confirmed SHA to `.deploy/release-history` (mode 0600, no duplicates). Until the history holds N releases, retention removes nothing. To start immediately after the first rollout of this task, seed it once with the known successful releases, oldest first, and pin the release tags:

```bash
cd /opt/volleytime
# successful releases only, oldest first; each must be a commit of the checkout
for sha in FULL_SHA_OLDEST FULL_SHA_NEXT; do git cat-file -e "$sha^{commit}" && printf '%s\n' "$sha"; done >> .deploy/release-history
printf '%s # %s\n' 6143f4256b9da555a90249aeb7de2ccac022521e v0.2.0 >> .deploy/retain-pins
chmod 600 .deploy/release-history .deploy/retain-pins
```

Add the `v0.1.7` pin (`b056806`) by its full SHA only while the application rollback to it is still allowed (see [v0.2.0 rollback guard](#v020-release-flags-and-rollback-guard-task-2071)); remove a pin by deleting its line.

**Manual cleanup.** Use the helper of the current release, always with a dry run first, and record the output:

```bash
cd /opt/volleytime
current="$(sed -n 's/^RELEASE_VERSION=//p' .env.images)"
bash ".deploy/incoming/$current/scripts/deploy-image-bundle.sh" prune-retained "$current" --dry-run
bash ".deploy/incoming/$current/scripts/deploy-image-bundle.sh" prune-retained "$current"
```

The VPS does not build in the image-bundle path, so build cache appears only after a manual build; clean it then with `docker builder prune` after the dry-run review. Anything outside the policy (old GHCR or `:latest` images, `ghcr-*` staging) is removed only by a reviewed manual decision with the owner's approval.

**Monitoring.** Deploy reads `df -Pk` on the VPS at the end of every run (**Read VPS disk usage**, read-only) and writes a table to the job summary (**Report VPS disk in job summary**, `scripts/disk-status.sh`); below 25% or 5 GiB free it adds a `::warning::` annotation. The scheduled workflow `vps-disk-monitor.yml` runs the same read-only check every 6 hours (and on `workflow_dispatch`) with the existing `VPS_HOST`/`VPS_SSH_KEY`/`VPS_KNOWN_HOSTS`, outside the `production` environment. Low space or an unreachable VPS fails the run, and GitHub notifies about the failed scheduled workflow. If the repository variable `OPS_ALERT_TELEGRAM_CHAT_ID` holds the owner's Telegram chat id, the run also sends an alert through the existing bot (`TELEGRAM_BOT_TOKEN`); the owner must have started the bot. On a warning: read the prune step log, check the keep set, then run the manual dry run above.

## Partial state and manual recovery checkpoint

The historical failed deployment had checkout/candidate manifest `a16eb2a2f821e5e8f46fd8749f12d571d7aeadf4`, but live web/bot/public health and previous manifest/pointer `67bbfe89acaac04992b8128d45cb1b40f8acc75c`. Recheck this state live before any action. Never derive the rollback target from checkout or candidate manifest alone. The image helper accepts an explainable partial state only when live health and previous manifest/pointer agree and all three old images exist locally. Before image import, backup or env snapshot, the staged `verify-live-rollback-env.sh` renders the previous Git SHA's Compose configuration with current `.env` and the previous manifest, merges the old local images' environment defaults and compares both services against live container `Config.Env` sets in memory. Only `SMOKE_TG_ID` may differ; missing/differing runtime keys, malformed JSON or inspection/rendering failure stop at a manual checkpoint without printing values. A changed app secret must be reconciled before the current env can serve as rollback evidence. GHCR rejects this partial state.

Phase markers in `.deploy/image-bundle-phase` are `verified → loaded → backed-up → migrated → activated → smoke-passed`, with failure/recovery markers as applicable. They are evidence hints, not proof of current state. Direct helper retries at `verified`/`loaded` revalidate old runtime; workflow reruns still refuse existing SHA staging. `backed-up`, `migrated`, unfinished activation and `rolled-back` require manual recovery review. Same-SHA `smoke-passed` retry verifies checkout and exact healthy runtime without changing previous history; an already-live target without that completed marker fails closed.

A completed `smoke-passed A` permits a later fast-forward B only while checkout, manifest and healthy runtime still agree on A; A becomes B's rollback target. A healthy GHCR SHA is also supported as previous runtime: preserve its exact GHCR image references and require all three images locally, without pulling or inventing local aliases. Reserved operation statuses 124/137/143/255 record `interrupted`, preserve the exit status and block automatic reset/restart or retry until manual audit.

For `image-bundle X → GHCR A → image-bundle B`, the old completed X marker is accepted only when `.deploy/ghcr-manual-phase` records `activated A`, checkout/manifest/exact live/public health agree on GHCR A, and X is an ancestor of A (A must then be an ancestor of B). This handoff preserves A's exact GHCR rollback images. An unfinished image phase, unfinished/mismatched GHCR phase, wrong live reference or unrelated ancestry still stops before import/backup.

After timeout, interruption, unexpected phase or rollback failure, use the normal/recovery key for a read-only audit:

```bash
cd /opt/volleytime
ps -ef | grep -E 'deploy-(image-bundle|ghcr-manual|local-build)|docker.*(load|compose|build)'
lslocks
git branch --show-current
git rev-parse HEAD
git status --porcelain --untracked-files=no
cat .deploy/image-bundle-phase .deploy/previous-git-sha .env.images .env.images.previous
docker ps --format '{{.Names}} {{.Status}} {{.Image}}'
docker image ls --no-trunc
df -Pk /opt/volleytime/.deploy/incoming /tmp
curl --fail --silent --show-error --max-time 10 https://volleytime.by/api/health
```

Missing phase files are evidence to investigate. Inspect Docker storage capacity, exact web/bot image tags/labels and bot health, backup gzip/permissions, schema migration state and synthetic cleanup through their runbooks without displaying env contents. Establish whether any PID still owns the lock and what mutation completed. Record the observed phase and selected recovery action before changing state. Do not blindly rerun, reboot, reset Git, delete phase/snapshot files, prune images or restore the database. Preserve private env snapshots, rollback images and backup; staging cleanup requires a verified result and saved evidence.

## Exact application rollback

R0.7 split pricing changes the application rollback boundary. A fixed-only runtime treats `split.price=0` as free and is unsafe once any split event exists. A disabled `EVENT_SPLIT_PRICING_ENABLED` only prevents creation; it does not make existing split data compatible. Full web/bot images carry `org.volleytime.event-split-pricing=1`; the helper independently checks immutable image identity, full SHA tag and OCI revision. A supplied capability label alone is never compatibility evidence.

Both deploy helpers use the same `.deploy/image-bundle.lock` for explicit rollback and controlled migration, activation, readiness and external-smoke recovery. Under this lock `verify-split-rollback.sh WEB_IMAGE BOT_IMAGE CAPTURED_RUNTIME_FILE` captures actual running web/bot IDs, immutable images, references, revision/capability and project/service identity, including duplicate/scaled writers. The staged `capture-split-writer-network.py` validates the direct `postgres:5432/volleytime` URL and exclusive IPv4/IPv6 ownership on PostgreSQL's same local bridge; host/shared/NAT/published-DB or ambiguous ownership fails closed without printing environment values. It rejects `postgres` ExtraHosts overrides and custom DNS configuration, and inspects all attached network members to prove `postgres` resolves solely to the captured PostgreSQL identity; normal frontend+backend web/bot topology is supported. The guard stops all project web/bot writers and proves none is running. Docker stop alone does not prove queued PostgreSQL transactions finished: fresh post-stop `pg_stat_activity` discovery covers the complete owned address set, including connections opened after capture. Targeted PostgreSQL16 `pg_terminate_backend(pid,10000)` waits for actual backend exit (30s statement bound), followed by explicit absence proof; unrelated addresses/sessions are not terminated. Only then does the existing PostgreSQL Compose service query `events.price_mode` schema/split rows authoritatively. Early absence of split rows is insufficient. Query errors and malformed results fail closed.

Private snapshots live in mode-0700 `.deploy/.split-recovery.*` directories; `runtime`, `runtime.network`, optional `runtime.recovery-network`, `git-sha`, `manifest`, `env` and, for GHCR, previous history record the exact recovery boundary. Do not print private env contents. Before the guard succeeds, Git, active manifest/env/history and image activation remain unchanged. Repeat `recheck CAPTURED_RUNTIME_FILE` immediately before source/config switch and before old activation: prove both writer and owned backend absence again and reject address reuse. Hold writers stopped until activation completes, retaining the lock through readiness/recovery. This is a short controlled rollback pause; normal user flows need no new global lock or persisted capability table.

Pre-stop failure retains the current runtime. Post-stop incompatibility/query failure starts only captured current container IDs after validating their immutable image and full revision again; fixed-only captured images can restart only after a successful quiescent no-split query. If any captured image is unsafe or any required identity is missing, recovery stops at the manual checkpoint. An old activation failure first restores exact boundary Git/manifest/env/history, then attempts only this captured compatible current recovery. Compose may have removed captured containers; in that case automatic recovery is deliberately refused, with exact source/config/snapshot locations for a reviewed roll-forward. Never start old unsafe fallback images, infer compatibility from a flag, delete split events/payments, or restore the DB to bypass the guard. Preserve snapshots, local images, backup and actual phase (`rollback-denied` or `rollback-recovery-failed`) for the read-only audit.

Recovery additionally captures network ownership of any running current/partial old-activation writers before stopping them. Unique private `runtime.recovery-network.XXXXXX` files survive failed attempts; every saved additional backend set plus the original captured set is validated and drained on every retry before restarting any writer. Unknown ownership, address reuse, termination timeout or failed absence proof leaves the exact-state manual checkpoint; it never broad-terminates a user/database or restores DB data. Validator checks remain active even when Python optimization is enabled.

The creation capability is rendered from the nonsecret GitHub repository variable `EVENT_SPLIT_PRICING_ENABLED`, enabled only by exact `true`; unset or any other value renders `false`. Keep it disabled until all six feature dependencies, Task 7 local review/exact-head CI, integrated-main five gates/whole-branch review/exact-main CI and runner image-bundle evidence pass. Then promote reviewed main by fast-forward to prod and enable the complete release using the approved rollout sequence. Local tests do not prove VPS stop behavior, real image labels, Telegram delivery or pilot acceptance.

v0.2.0 multi-seat booking (Task 20.1.2, migration `0025_multi_seat_booking`) adds `bookings.seats`, `waitlist_seats`, `incarnation`, `payments.booking_incarnation` and `seat_released_at` with constant defaults, a backfill and two compatibility triggers; the previous runtime keeps working on the new schema while every booking holds one seat. Writing more than one seat is enabled only by exact `EVENT_MULTI_SEAT_ENABLED=true`; the release task 20.7.1 renders the variable and extends this quiescent guard with `SELECT EXISTS (SELECT 1 FROM bookings WHERE seats > 1 OR waitlist_seats > 0)` and the image capability label `org.volleytime.event-multi-seat` ([v0.2.0 release flags](#v020-release-flags-and-rollback-guard-task-2071)); keep it unset (false) until that section allows enabling. Once such rows exist, a runtime without multi-seat support counts occupancy with `count(*)` and is unsafe; do not roll back to it or apply `packages/db/rollback/0025_multi_seat_booking.sql` while the query returns true.

v0.2.0 event join mode and invites (Task 20.1.3, migration `0026_event_join_mode_invites`) adds `events.join_mode` (constant DEFAULT `'open'`), `bookings.invite_id`, the FK `invite_links.event_id → events` with the CHECK `(type = 'event_join') = (event_id IS NOT NULL)`, and the table `event_invite_requests`; the previous runtime keeps working on the new schema while every event is `open`. Writing `join_mode = 'invite'` (event or group default) is enabled only by exact `EVENT_INVITE_MODE_ENABLED=true`; the release task 20.7.1 (item 7, owner decision 2026-10-15) renders the variable and extends this quiescent guard with the image capability label `org.volleytime.event-invite-mode` ([v0.2.0 release flags](#v020-release-flags-and-rollback-guard-task-2071)); keep it unset (false) until that section allows enabling. The guard query is `SELECT EXISTS (SELECT 1 FROM events WHERE join_mode = 'invite' AND status NOT IN ('cancelled', 'finished')) OR EXISTS (SELECT 1 FROM invite_links WHERE type = 'event_join' AND NOT is_revoked AND (expires_at IS NULL OR expires_at > now()) AND (max_uses IS NULL OR uses_count < max_uses))`; before Promote `SELECT id FROM organizations WHERE default_join_mode = 'invite'` must return 0 rows. Once such events or live event links exist, a runtime without invite support lets any member book them (or would accept a link in redeem, at most as a pending application since event links carry `default_member_status = 'pending'`); do not roll back to it while the query returns true. `packages/db/rollback/0026_event_join_mode_invites.sql` refuses with the same predicate and deletes `event_join` invite links. v0.2.0 event series (Task 20.2.2, migration `0027_event_series`) adds the table `event_series` (enum `event_series_status`, unique `(organization_id, idempotency_key)`), nullable `events.series_id` (FK `ON DELETE SET NULL`) and `events.series_date`, `UNIQUE (series_id, series_date)` and the CHECK `series_id IS NULL OR series_date IS NOT NULL`. Series dates are ordinary `events` rows, so the previous runtime reads, edits and cancels them unchanged: by owner decision (D-04 (C), 2026-10-15) there is no feature flag, no application rollback guard extension and no capability label (release task 20.7.1, item 8 verifies the old runtime on the candidate). `packages/db/rollback/0027_event_series.sql` refuses while `SELECT EXISTS (SELECT 1 FROM event_series)` returns true, because it would drop the series rules and templates; deleting series is an operator decision after `pg_dump -t event_series` and keeps events and bookings. v0.2.0 notification feed (Task 20.3.2, migration `0029_notifications_feed`) adds the table `notifications` (enums `notification_type`, `notification_delivery_status`; `UNIQUE (recipient_user_id, dedup_key)`), nullable `users.quiet_hours_start/end` (CHECK `0..1439`, both or neither) and `users.bot_blocked_at`; it is additive, and the previous runtime ignores the new columns and table. `packages/db/rollback/0029_notifications_feed.sql` refuses while `SELECT EXISTS (SELECT 1 FROM notifications) OR EXISTS (SELECT 1 FROM users WHERE quiet_hours_start IS NOT NULL)` returns true, because the feed history and quiet hours cannot be recovered. Procedure when a rollback is needed anyway (operator decision): `pg_dump -t notifications` to a file outside the container, then `DELETE FROM notifications; UPDATE users SET quiet_hours_start = NULL, quiet_hours_end = NULL;`, then the rollback in one transaction (below). `users.bot_blocked_at` does not block the rollback. Apply rollback scripts (0025, 0026, 0027, 0029) only as one transaction that stops on the first error: `psql -v ON_ERROR_STOP=1 -1 -f packages/db/rollback/<tag>.sql` (or `pnpm db:rollback`, which runs the script and the journal delete in one transaction).

v0.2.0 Telegram chat link (Task 20.3.4, migration `0031_telegram_chat_link`) adds the enum `telegram_chat_link_status` and the tables `organization_telegram_chats` (partial unique indexes `WHERE status <> 'unlinked'` on `telegram_chat_id` and on `organization_id`, CHECKs on `chat_type`, `invalid_reason` and `unlink_reason`) and `telegram_chat_link_codes` (SHA-256 of a one-time code, 15-minute TTL). It is additive and the previous runtime neither reads nor writes these tables, so by the same reasoning as event series (rule 4 of the ADR v3 compatibility rules) there is no feature flag, no extension of the application rollback guard and no capability label; release task 20.7.1, item 11 verifies the old runtime on the candidate. New runtime behavior is reachable only through an organizer-issued code: the bot accepts `/link <code>` in a group from a chat administrator and handles `my_chat_member` in groups; an announcement posts only to a linked, valid chat. `packages/db/rollback/0031_telegram_chat_link.sql` refuses while `SELECT EXISTS (SELECT 1 FROM organization_telegram_chats WHERE status <> 'unlinked')` returns true, because a link cannot be restored without a new code and a chat administrator; unlinked history rows and unused codes do not block it. Procedure when a rollback is needed anyway (operator decision): `pg_dump -t organization_telegram_chats` to a file outside the container, `UPDATE organization_telegram_chats SET status = 'unlinked', invalid_reason = NULL, unlink_reason = 'organizer', unlinked_at = now() WHERE status <> 'unlinked'`, then the rollback in one transaction (`pnpm db:rollback`, below). Production wiring is owner work (20.7.1, item 11): group announcements use `https://t.me/<bot>?startapp=event_<id>` buttons, which open the Mini App only when BotFather has the bot's main Mini App configured, and the bot must be allowed to join groups. Apply rollback script 0031 together with 0025, 0026, 0027 and 0029 only as one transaction that stops on the first error.

The SHA argument identifies the **failed candidate**, not an arbitrary target. After a read-only audit confirms eligibility, run the helper preserved in that candidate's staging:

```bash
cd /opt/volleytime
bash .deploy/incoming/FULL_CANDIDATE_SHA/scripts/deploy-image-bundle.sh rollback FULL_CANDIDATE_SHA
```

Only matching `activated`/`smoke-passed` phases are eligible. The helper verifies candidate checkout, clean tracked `prod`, old ancestor commit, previous pointer/manifest/env snapshot, local old images and explainable runtime tags. After the quiescent authoritative guard above succeeds, it restores old Git, exact SHA manifest and saved env, starts old web/bot with `--no-build`, and checks old web/bot/DB/public health. It does not build or pull images.

A controlled backup failure does not advance Git. Controlled migration, activation and readiness failures all enter the same quiescent compatibility guard before any downgrade. Migration recovery restarts only captured unchanged writers after restoring source/config. Old source/runtime recovery is allowed only when authoritative data and image compatibility permit it; otherwise retain/recover compatible current runtime and report the exact state for roll-forward. Actions requests rollback after external smoke only when activation succeeded and smoke explicitly reported a controlled failure. Transport errors, smoke timeout, ambiguous remote state and failed rollback require manual audit; they must not be reported as successful releases.

**Database migrations are not automatically reversed.** R0 production migrations must be forward-compatible and remain backward-compatible with the previous application. A destructive migration needs a separately reviewed database recovery plan and tested restore. Historical local-build rollback/rebuild commands are not recovery commands for this path.

## v0.2.0 release flags and rollback guard (Task 20.7.1)

Release task 20.7.1 (items 5–9, 11) wires the v0.2.0 capabilities the same way as `EVENT_SPLIT_PRICING_ENABLED`. Every flag is a **nonsecret GitHub repository variable**; the Deploy step «Prepare production env» passes it from `vars.*` (owner decision 2026-10-26, [decision log](../decisions/2026-10-12-reference-v3-decisions.md)) and `scripts/render-production-env.mjs` writes it into `.env.production`. Web and bot receive it through `env_file: .env`; Compose does not change.

| Repository variable             | Rendered value                                                                                   | Enables (owning task)                                                 | Image capability label             |
| ------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | ---------------------------------- |
| `EVENT_BALANCE_ENFORCED`        | exact `true`, otherwise `false`                                                                  | debiting the event balance on publish (20.2.1)                        | none (ADR v3 compatibility rule 5) |
| `EVENT_MULTI_SEAT_ENABLED`      | exact `true`, otherwise `false`                                                                  | bookings with more than one seat (20.1.2)                             | `org.volleytime.event-multi-seat`  |
| `EVENT_INVITE_MODE_ENABLED`     | exact `true`, otherwise `false`                                                                  | `join_mode = 'invite'` for events and group defaults (20.1.3)         | `org.volleytime.event-invite-mode` |
| `SCHEDULER_ENABLED`             | exact `true`, otherwise `false`                                                                  | scheduler loop, `booking_opens_at`, waitlist offers with TTL (20.3.1) | `org.volleytime.event-scheduler`   |
| `TELEGRAM_LOGIN_WIDGET_ENABLED` | exact `true`, otherwise `false`                                                                  | Telegram Login Widget on `/auth/login` (20.5.1, D-05)                 | none (no data, see below)          |
| `SCHEDULER_INTERVAL_MS`         | unset → `15000`; an integer `1000`–`60000`; anything else stops the render before any VPS access | scheduler pass interval (read only while `SCHEDULER_ENABLED=true`)    | —                                  |

The **first v0.2.0 rollout leaves all five flags unset (false)**: the release is deployed with balance debiting, multi-seat writes, invite mode, the scheduler and the Telegram Login Widget off.

**Owner rollout rules (2026-10-26).** Flags are enabled **one at a time**, each with its own release commit on `main` and the owner's explicit confirmation. Once multi-seat, invite or scheduler data exists, an application rollback to v0.1.7 is refused and the only recovery is a roll-forward to a new release.

**How a flag change takes effect.** The env is rendered only by a Deploy run, so changing a repository variable does nothing until the next image-bundle deployment of a **new** `prod` SHA installs the candidate env after the backup. Promote never redeploys the SHA already on `prod`; enable a flag together with the next reviewed `main` SHA (for example the release evidence commit of 20.7.1, item 4). The GHCR path requires the staged env to be byte-identical to the live env, so a flag change goes only through image-bundle. Do not edit `/opt/volleytime/.env` by hand: before the next import `verify-live-rollback-env.sh` compares the live web/bot `Config.Env` with the previous Compose rendering and current `.env`; a flag changed in `.env` without recreating the containers (or a container missing a rendered key) stops that deployment at the manual checkpoint (key-set or value mismatch). The guard itself needs no change for the new keys: they are ordinary `.env` keys present in both the live containers and the rendering. After a rollout, read the effective flags without printing env through the authenticated organization endpoint `GET /api/organizations/{orgId}` → `capabilities.eventMultiSeat`, `eventInviteMode`, `eventScheduler`.

**Rollback guard.** Full v0.2.0 web and bot runtime images carry `org.volleytime.event-split-pricing`, `org.volleytime.event-multi-seat`, `org.volleytime.event-invite-mode` and `org.volleytime.event-scheduler`, each `"1"`. Under the deploy lock, after writers stop and their PostgreSQL backends are drained, `verify-split-rollback.sh` checks every capability: if its schema exists and the data query below returns true, **both** target images must carry the label, otherwise the downgrade is denied (`<capability> rows require compatible web and bot images`) and only the captured current writers are restarted. A schema without the migration needs no label (the target runtime is the one that ran on it). A partially present capability schema, a query error or a malformed result fails closed; a captured current writer without a label restarts during recovery only after the same quiescent query proves no such rows. Labels alone are never compatibility evidence: image ID, full SHA tag and OCI revision are verified first. Every schema and data query runs as `SET search_path TO pg_catalog, public; SELECT …`, so a `"$user"` or other schema earlier in the role's search_path cannot shadow the public tables; the guard strips one leading `SET` tag line and then accepts exactly `t` or `f`.

| Capability          | Data a runtime without it misreads                                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `split`             | `SELECT EXISTS (SELECT 1 FROM events WHERE price_mode='split')`                                                                                                                                                                                                                                  |
| `multi-seat`        | `SELECT EXISTS (SELECT 1 FROM bookings WHERE seats > 1 OR waitlist_seats > 0)`                                                                                                                                                                                                                   |
| `invite-mode`       | `SELECT EXISTS (SELECT 1 FROM events WHERE join_mode = 'invite' AND status NOT IN ('cancelled', 'finished')) OR EXISTS (SELECT 1 FROM invite_links WHERE type = 'event_join' AND NOT is_revoked AND (expires_at IS NULL OR expires_at > now()) AND (max_uses IS NULL OR uses_count < max_uses))` |
| `scheduler`         | `SELECT EXISTS (SELECT 1 FROM waitlist_offers WHERE status = 'offered') OR EXISTS (SELECT 1 FROM events WHERE booking_opens_at > now() AND status IN ('draft', 'published', 'closed'))`                                                                                                          |
| `collections`       | `SELECT EXISTS (SELECT 1 FROM payments WHERE collection_id IS NOT NULL AND status = 'pending')` (v0.3.0, 21.2.4; label `org.volleytime.collections`)                                                                                                                                             |
| `group-soft-delete` | `SELECT EXISTS (SELECT 1 FROM organizations WHERE deleted_at IS NOT NULL)` (v0.3.0, 21.2.17; label `org.volleytime.group-soft-delete`)                                                                                                                                                           |

The previous production runtime (v0.1.7 images) carries only the split label. Once multi-seat, invite or scheduler data exists, the guard refuses an application rollback to it; the recovery is a reviewed roll-forward. A disabled flag does not make existing data compatible. Run read-only checks on the VPS through the existing PostgreSQL service:

```bash
cd /opt/volleytime
docker compose -f docker-compose.prod.yml --env-file .env --env-file .env.images exec -T postgres \
  psql -U volley -d volleytime -v ON_ERROR_STOP=1 -Atc "<query>"
```

### Before Promote of v0.2.0

- Item 7: `SELECT id FROM organizations WHERE default_join_mode = 'invite'` must return 0 rows. The column comes from migration `0021_group_settings_v3`; if `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='organizations' AND column_name='default_join_mode')` returns `f`, the check passes trivially. Record the result with the release evidence.
- Confirm that the repository variables `EVENT_BALANCE_ENFORCED`, `EVENT_MULTI_SEAT_ENABLED`, `EVENT_INVITE_MODE_ENABLED`, `SCHEDULER_ENABLED` and `TELEGRAM_LOGIN_WIDGET_ENABLED` are unset or not exactly `true` (`gh variable list --repo trafficolog/volleytime`; names and values are nonsecret).
- After activation, inspect both runtime images and record the four capability labels with the image evidence: `docker image inspect --format '{{json .Config.Labels}}' "$(sed -n 's/^WEB_IMAGE=//p' .env.images)"` (same for `BOT_IMAGE`).

### Event balance (item 5, `EVENT_BALANCE_ENFORCED`)

1. Deploy the full release with the flag unset: publishing does not debit; refunds on cancellation need an existing `spend` and are unaffected.
2. From the migrator container of the deployed release, run the reconciliation report without `--apply` and review it. The operator is an active platform team member with the role Owner, Admin or Finance (`platform_staff`, task 29.3.1; the user must be active), given by exactly one of `--operator-id <users.id>` or `--operator <email>` (both or neither is an error); it is attribution, not authentication. Production users sign in through Telegram and have no email, so the id form is the primary one: `ROOT_USER_ID` is the `users.id` of the operator's own active account with one of those roles. It is recorded as the author in the balance journal and `audit_log`, and it is not in `.env` or GitHub. Set it only in the operator's SSH shell, and find it first with the read-only query `SELECT u.id, u.name, u.telegram_username, s.role FROM users u JOIN platform_staff s ON s.user_id = u.id WHERE s.role IN ('owner', 'admin', 'finance') AND u.is_active` through the PostgreSQL service above. The command refuses an id (or email) that is not such an active member (`forbidden.root_only`). The email form `--operator "$ROOT_EMAIL"` (case-insensitive, for an operator that has an email) stays supported. Locally the same command is `pnpm db:event-balance reconcile --operator-id "${ROOT_USER_ID:?set your users.id}"`; the migrator image has no package manager at runtime, so on the VPS call the bundled `tsx` directly:

   ```bash
   cd /opt/volleytime
   ROOT_USER_ID='<users.id>' # replace with your own users.id from the query above; the placeholder is rejected by the CLI
   docker compose -f docker-compose.prod.yml --env-file .env --env-file .env.images \
     run --rm --no-deps --pull never migrate \
     node ./node_modules/tsx/dist/cli.mjs src/event-balance-operator.ts reconcile --operator-id "${ROOT_USER_ID:?set your users.id}"
   # email form (root admin with an email): ... reconcile --operator "${ROOT_EMAIL:?set your root email}"
   ```

   The report lists projection drift against the journal, organizations without a starting grant (neither `demo_grant` nor `pilot_grant`: created by a runtime without the balance) and published events without a debit since `--since` (default: the first `pilot_grant`, i.e. migration 0024). Events published while the flag is off are expected in that list and are not debited retroactively (D-12); drift requires investigation before enabling.

3. By operator decision, rerun the same command with `--apply`: it grants the demo quota only to organizations without a starting grant (audit action `event_balance.demo_reconciled`). Drift and unspent events are corrected only by explicit `correct` commands with a comment.
4. Enable `EVENT_BALANCE_ENFORCED=true` only after the full release is deployed, smoke-passed and the report is reviewed, with the next Promote (see «How a flag change takes effect»).

There is no balance capability label and no guard extension (ADR v3 compatibility rule 5): a runtime without the balance, or v0.2.0 with the flag off after a rollback to its saved env, creates events without `spend` and does not corrupt data. After a roll-forward, run `reconcile` with `--since <ISO time the flag was enabled>`: events published by the rolled-back runtime appear as unspent, and organizations it created appear without a starting grant; fix them with `--apply` (demo quota) and `correct` by operator decision. Such events get no refund on cancellation because no `spend` exists.

### Multi-seat bookings (item 6) and invite mode (item 7)

Enable `EVENT_MULTI_SEAT_ENABLED` and `EVENT_INVITE_MODE_ENABLED` only after the full release is deployed and smoke-passed, and only after the rollback guard above has been verified on the candidate (CI fake-shell and real-PostgreSQL guard evidence plus the recorded image labels). The flags only gate writes; after the first such row exists the previous runtime is no longer a rollback target.

### Telegram Login Widget (20.5.1, `TELEGRAM_LOGIN_WIDGET_ENABLED`)

Wired by owner decision 2026-10-26 ([decision log](../decisions/2026-10-12-reference-v3-decisions.md)): `scripts/render-production-env.mjs` renders `TELEGRAM_LOGIN_WIDGET_ENABLED="true"` only for the exact value `true` (otherwise `"false"`; `1`, `TRUE` and padded values render `false`), and the Deploy step «Prepare production env» passes it from `vars.TELEGRAM_LOGIN_WIDGET_ENABLED`. It stays off until the owner explicitly decides to turn it on.

- **Runtime, not build time.** Only the web process reads it, on every `GET /api/auth/login-options` request (`process.env` in the Nitro handler; the bot token's numeric prefix is the public `bot_id`) and at startup (`00.config-check`). It is not in Nuxt `runtimeConfig`, so no build argument or `NUXT_PUBLIC_*` variable is involved and the image is not rebuilt. Web receives it through `env_file: .env`; Compose does not change.
- **Prerequisites.** BotFather `/setdomain` → production bot → `volleytime.by` (done by the owner, 2026-10-26). Caddy CSP already allows `https://telegram.org` and `https://oauth.telegram.org`.
- **Turning it on.** Set the repository variable to exactly `true` (`gh variable set TELEGRAM_LOGIN_WIDGET_ENABLED --body true --repo trafficolog/volleytime`) immediately before the Promote of the next reviewed `main` SHA; as with the other flags (see «How a flag change takes effect») nothing happens until a Deploy of a **new** SHA recreates web with the rendered env. Do not edit `/opt/volleytime/.env` by hand.
- **Checks after the Deploy is `smoke-passed`.** `curl -s https://volleytime.by/api/auth/login-options` returns `{"telegramWidget":{"botId":<number>}}` (no token; `null` means the flag did not arrive). `https://volleytime.by/auth/login` shows the «Войти через Telegram» button below the email form. Logging in with a real Telegram account opens the cabinet and the session survives a reload; the email-code login still works.
- **Turning it off / rollback.** Delete the variable (or set it to anything but `true`) and Promote a new SHA: the endpoint returns `telegramWidget: null` and the button disappears. The flag has no stored data, no migration and no capability label. Rolling back to a runtime without the widget is harmless: the old runtime ignores the variable, and `verify-live-rollback-env.sh` compares the previous Compose rendering with the live env, where the key is present on both sides (contract cases in `live-rollback-env-contract.test.ts`).

### Scheduler (item 9, `SCHEDULER_ENABLED`)

The scheduler loop runs inside the web process (Nitro plugin); there is no separate container and no Compose change. Several web instances are safe (`SKIP LOCKED` jobs, per-event advisory locks).

- **Enable** only after the full release is deployed and smoke-passed and the guard is verified, with the next Promote. `SCHEDULER_INTERVAL_MS` stays unset (15 s) unless the owner decides otherwise.
- **Monitor** after enabling: `docker logs --since 1h vt_web 2>&1 | grep '\[scheduler\]'` must show `[scheduler] started` after every web start and no repeating `[scheduler] tick failed`; `SELECT kind, count(*) FROM scheduled_jobs WHERE status = 'failed' GROUP BY kind` (failed deliveries after exhausted retries, `last_error` holds the reason); `SELECT event_id, last_error FROM scheduled_jobs WHERE kind = 'event.close_skipped'` (split events the scheduler could not settle automatically; the organizer settles them manually, the alert is logged once).
- **Turning the flag off** (redeploy with the variable unset; verify on the candidate): the loop does not start. There is no automatic closing (the organizer closes booking; the closing deadline is not enforced), no reminders and no «booking is open» notifications. An already set future `booking_opens_at` still keeps booking closed until that moment, but a new one cannot be set (409 `event.scheduler_disabled`). Active offers hold their seats until they expire and are then closed lazily at the next seat release (the player leaves the waitlist); the previous automatic promotion skips a booking with an active offer. Queued notifications wait for the scheduler to be enabled again; outdated ones are skipped by the relevance check.
- **Rollback.** The application guard checks the `scheduler` predicate above. Migration rollback `packages/db/rollback/0028_event_jobs.sql` refuses with the same predicate; apply it like the other v0.2.0 rollback scripts, as one transaction that stops on the first error.

### Event series (item 8) and Telegram chat link (item 11): candidate checks without flags

Neither adds a flag, a capability label or an application guard extension (owner decisions D-04 (C) and 2026-10-20). Verify on the candidate (20.7.1, items 8 and 11) that the previous **application** runtime works on the new schema:

- Series: with an existing series, the previous runtime reads, edits and cancels series dates as ordinary events. Migration rollback 0027 is allowed only while `SELECT EXISTS (SELECT 1 FROM event_series)` is false; deleting series is an operator decision after `pg_dump -t event_series` (events and bookings stay).
- Chat link: the previous runtime works on the schema with empty and with filled `organization_telegram_chats` and `telegram_chat_link_codes`. Migration rollback 0031 refuses while linked chats exist (see the chat link paragraph above). No new environment variables (`TELEGRAM_BOT_USERNAME`, `BOT_INTERNAL_URL`, `BOT_INTERNAL_SECRET` are reused).

Record these candidate observations in the release evidence; repository tests do not establish them.

## v0.3.0 collections: flag, migration and rollback guard (Task 21.2.4)

Migration `0032_collections` is additive: enum `collection_status`, table `collections`, nullable `payments.collection_id` with a composite FK to the collection of the same organization, a partial unique index (one pending pledge per player and collection) and `CHECK payments_single_target` (`num_nonnulls(booking_id, subscription_id, collection_id) <= 1`). The CHECK validates existing rows inside the migration transaction (ADR v3 compatibility rule 3). Before Promote, run the read-only preflight through the PostgreSQL service above; it must return `0`, otherwise stop and investigate before migrating:

```sql
SELECT count(*) FROM payments WHERE booking_id IS NOT NULL AND subscription_id IS NOT NULL;
```

- **Flag `COLLECTIONS_ENABLED`** (exact `true`, otherwise off) gates only _new_ collections and pledges (409 `collection.disabled`); reading, editing, completing and cancelling collections and confirming or rejecting existing pledges always work. It is read at runtime by web (`process.env`), not at build time. Release task 21.3.1 (item 4) wires it like the v0.2.0 flags: the Deploy step «Prepare production env» passes the nonsecret repository variable `vars.COLLECTIONS_ENABLED`, and `scripts/render-production-env.mjs` renders `COLLECTIONS_ENABLED="true"` only for the exact value `true` (unset, `1`, `TRUE` and padded values render `"false"`); web and bot receive it through `env_file: .env`. The **first v0.3.0 rollout leaves the variable unset (false)**. Enable it only after the owner accepts the full v0.3.0 release (deployed, smoke-passed, guard verified on the candidate), with its own release commit on `main` and the owner's confirmation; as with the other flags (see «How a flag change takes effect») it takes effect only with the Deploy of a **new** `prod` SHA. Read the effective value through `GET /api/organizations/{orgId}` → `capabilities.collections`.
- **Before Promote of v0.3.0 (release task 21.3.1).** Record every result in the release evidence. Do not reapply the v0.2.0 «all five flags unset» item: `EVENT_SPLIT_PRICING_ENABLED`, `EVENT_BALANCE_ENFORCED`, `EVENT_MULTI_SEAT_ENABLED`, `EVENT_INVITE_MODE_ENABLED` and `SCHEDULER_ENABLED` are already `true` in production and stay as they are.
  - 0032 preflight above returns `0`.
  - 0039 preflights ([v0.3.0 ownership transfer and soft group delete](#v030-ownership-transfer-and-soft-group-delete-guard-extension-task-21217)): the duplicate-owner query returns 0 rows, and the `owner_user_id` membership-mismatch query returns 0 rows.
  - `COLLECTIONS_ENABLED` is unset or not exactly `true` (`gh variable list --repo trafficolog/volleytime`).
  - The Deploy run creates a validated backup before migrations 0032–0039 (v0.3.0); the v0.3.2 Deploy does the same before 0040 ([v0.3.2 venue hourly price](#v032-venue-hourly-price-no-flag-no-guard-extension-task-21413)), so the full range on a pre-v0.3.0 base is 0032–0040.
  - After activation: health `release=<SHA>` for web, bot and the public endpoint; web and bot image labels (command in «Before Promote of v0.2.0») include all six capability labels `org.volleytime.event-split-pricing`, `event-multi-seat`, `event-invite-mode`, `event-scheduler`, `collections`, `group-soft-delete`, each `"1"`; `GET /api/organizations/{orgId}` → `capabilities.collections = false`.
- **Why the guard.** A runtime without collections (v0.2.0) lists a pending pledge as a payment without a target and, if an organizer confirms it there, writes cash income `payment_income` («Оплата абонемента») instead of `contribution`. Web and bot images carry `org.volleytime.collections="1"`; with pending pledges the guard denies a target without the label (`collections rows require compatible web and bot images`). Confirmed, rejected and refunded contributions do not block a rollback. To make v0.2.0 a rollback target again, confirm or reject the pending pledges on the current runtime first.
- **Migration rollback** `packages/db/rollback/0032_collections.sql` refuses while `SELECT EXISTS (SELECT 1 FROM collections)` is true: dropping `collection_id` would lose which collection the money belongs to. Removing collections is an operator decision after `pg_dump -t collections -t payments`: `UPDATE payments SET collection_id = NULL WHERE collection_id IS NOT NULL; DELETE FROM collections;` and the rollback in one transaction (payments and cash entries stay).

## v0.3.0 cash desk method and categories: no flag, no guard extension (Task 21.2.19)

Migration `0033_ledger_method_categories` is additive: enum values `ledger_category` `balls`, `referee`, `coach` (`ADD VALUE IF NOT EXISTS`), nullable `ledger_entries.method` (type `payment_method`) and `CHECK ledger_entries_method_chk` (`method IS NULL OR method IN ('cash', 'transfer')`). It needs no preflight: the CHECK is added on a new column that is `NULL` in every existing row.

- **Application rollback to v0.2.0 needs no flag, capability label or guard predicate.** Verified against the v0.2.0 sources: that runtime never selects or writes `ledger_entries.method` (explicit column lists; `RETURNING` only its own columns), sums the cash desk by `type` and `currency` only, and has no exhaustive switch on `category`. A row with a new category is shown by its raw key (`label()` falls back to the key; cosmetic) and listed in the journal; balance and period totals are unchanged. The old runtime cannot create such rows (its zod enums reject them). Therefore `scripts/verify-split-rollback.sh`, the capability labels and `split-rollback-contract.test.ts` are unchanged.
- **Migration rollback** `packages/db/rollback/0033_ledger_method_categories.sql` refuses while `SELECT EXISTS (SELECT 1 FROM ledger_entries WHERE method IS NOT NULL OR category IN ('balls', 'referee', 'coach'))` is true: dropping `method` would lose the recorded payment method, and the cash desk is append-only (entries are not deleted). With such rows the schema stays and the recovery is a reviewed roll-forward. PostgreSQL cannot drop enum values, so after a rollback `balls`, `referee` and `coach` remain in the type unused (as after 0017 and 0018); re-applying 0033 adds them with `IF NOT EXISTS`.

## v0.3.0 player position: no flag, no guard extension (Task 21.2.22)

Migration `0034_player_position` is additive: enum `player_position` (`setter`, `outside_hitter`, `opposite`, `middle_blocker`, `libero`, `utility`) and nullable `organization_members.position`. It needs no preflight: the column is `NULL` in every existing row and has no CHECK or FK on existing data.

- **Application rollback to v0.2.0 needs no flag, capability label or guard predicate.** Verified against the v0.2.0 sources (tag `v0.2.0`): that runtime reads and writes `organization_members` only through Drizzle with its own schema (explicit column lists, `RETURNING` of its own columns), has no `SELECT *` or strict row validation on the table, and never reads or writes `position`. A position set by the new runtime is invisible to the old one and is neither lost nor corrupted; the old runtime cannot create one. No data the old runtime would misread exists, so `scripts/verify-split-rollback.sh`, the capability labels and `split-rollback-contract.test.ts` are unchanged.
- **Migration rollback** `packages/db/rollback/0034_player_position.sql` refuses while `SELECT EXISTS (SELECT 1 FROM organization_members WHERE position IS NOT NULL)` is true: the position is entered by organizers by hand and cannot be recovered. With such rows the schema stays (roll-forward). Clearing positions (`UPDATE organization_members SET position = NULL`) is an operator decision after `pg_dump -t organization_members`, then the rollback in one transaction (`pnpm db:rollback`). The type `player_position` is dropped with the column; re-applying 0034 creates it again.

## v0.3.0 schedule slots: no flag, no guard extension (Task 21.2.12)

Migration `0035_schedule_slots` is additive: a new table `schedule_slots` (organization CASCADE, optional venue with `ON DELETE SET NULL` as a safety net (a venue used by a slot is archived, not deleted), CHECK on weekday, time, duration, places, title and type). It needs no preflight: the table starts empty and no existing table references it.

- **Application rollback to v0.2.0 needs no flag, capability label or guard predicate.** The v0.2.0 runtime has no code that reads or writes `schedule_slots`; slots are consumed only by the new cabinet form, which fills fields and then calls the unchanged event and series endpoints. Events and series created from a slot are ordinary rows the old runtime already handles. Therefore `scripts/verify-split-rollback.sh`, the capability labels and `split-rollback-contract.test.ts` are unchanged.
- **Migration rollback** `packages/db/rollback/0035_schedule_slots.sql` refuses while `SELECT EXISTS (SELECT 1 FROM schedule_slots)` is true: slots are entered by organizers by hand and cannot be recovered. With such rows the schema stays (roll-forward). Deleting slots (`DELETE FROM schedule_slots`) is an operator decision after `pg_dump -t schedule_slots`, then the rollback in one transaction (`pnpm db:rollback`). Events and series created from slots are not touched.

## v0.3.0 payment methods: no flag, no guard extension (Task 21.2.11)

Migration `0036_organization_payment_methods` is additive: a new table `organization_payment_methods` (organization CASCADE, `method` limited to `cash`/`transfer` by CHECK, `card_last4` CHECK of exactly four digits, requisites only for transfer, UNIQUE per organization and method). It needs no preflight: the table starts empty and no existing table references it. A group without a row keeps both methods enabled without requisites, as before.

- **Application rollback to v0.2.0 needs no flag, capability label or guard predicate.** The v0.2.0 runtime has no code that reads or writes `organization_payment_methods`, and bookings, payments and the cashbox never consult it in the new runtime either (the setting only changes what a player sees on the pay screen). Therefore `scripts/verify-split-rollback.sh`, the capability labels and `split-rollback-contract.test.ts` are unchanged.
- **Migration rollback** `packages/db/rollback/0036_organization_payment_methods.sql` refuses while any row has `enabled = false` or any of `bank`, `card_last4`, `recipient` set: these are entered by organizers by hand and cannot be recovered. With such rows the schema stays (roll-forward). Clearing them is an operator decision after `pg_dump -t organization_payment_methods`, then the rollback in one transaction (`pnpm db:rollback`). Rows left at the default (enabled, no requisites) are dropped without loss.

## v0.3.0 group logo and short link: no flag, no guard extension (Task 21.2.16)

Migration `0038_organization_logo_short_link` is additive and forward-compatible: a new table `organization_logos` (PK `organization_id` with CASCADE, `data bytea`, `mime_type` limited to `image/png`/`image/jpeg` by CHECK, `size_bytes` 1..1048576 and equal to `octet_length(data)` by CHECK, author, `updated_at`) and two nullable columns on `organizations`: `short_link varchar(32)` (CHECK of the format `^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$` without `--`, unique index `organizations_short_link_uniq`; stored lowercase, so uniqueness is case-insensitive) and `logo_updated_at` (NULL means no logo; it is the version in the ETag and in the `?v=` of the URL). `organizations.slug` is not touched. It needs no preflight: both columns start NULL and the table starts empty. The logo limit (1 MB), the PNG/JPEG-only rule (no SVG), the square-image rule (dimensions read from the PNG IHDR or the JPEG SOFn header, no decoding), the magic-byte and declared-type checks live in the application (`packages/core/src/organization-branding`); the CHECKs are a backstop. Reserved short links (`app`, `m`, `api`, `admin`, `login` and the top-level routes) are enforced in the application only, guarded by `apps/web/server/utils/short-link-reserved.test.ts`.

- **Application rollback to v0.2.0 needs no flag, capability label or guard predicate.** The v0.2.0 runtime does not read or write `short_link`, `logo_updated_at` or `organization_logos`: its group queries ignore the new columns and nothing joins the new table. A stored logo or short link is only displayed by the new runtime (the switcher, the Mini App header, the cabinet settings); resolving the short link to a public page belongs to 24.1.2. Therefore `scripts/verify-split-rollback.sh`, the capability labels and `split-rollback-contract.test.ts` are unchanged.
- **Migration rollback** `packages/db/rollback/0038_organization_logo_short_link.sql` refuses while `organization_logos` has a row or any group has `short_link` or `logo_updated_at` set: the logo cannot be recovered and the address may already be shared with players. With such values the schema stays (roll-forward). Clearing them is an operator decision after `pg_dump -t organization_logos` and `SELECT id, short_link FROM organizations WHERE short_link IS NOT NULL`, then the rollback in one transaction (`pnpm db:rollback`).
- **Size note.** Logos live in Postgres (at most 1 MB each, one per group), so they are included in `pg_dump` backups and in the restore test; there is no separate file store to back up.
- **Public logo read.** `GET /api/organizations/{id}/logo` needs no session (owner decision 2026-11-09); it is the only unauthenticated route under `/api/organizations` and is rate-limited per client by `LOGO_RATE_LIMIT` (default 600) per `LOGO_RATE_WINDOW_MS` (default 60000). Responses carry `Cache-Control: public, max-age=300, must-revalidate` and an ETag, so a CDN or proxy may cache them; a replaced or deleted logo can therefore show for up to five minutes. Behind the reverse proxy set `TRUSTED_PROXY=1` as for the other public routes so the limit keys on the real client.

## v0.3.0 group notification switches: no flag, no guard extension (Task 21.2.14)

Migration `0037_org_notification_settings` is additive: a new table `organization_notification_settings` (organization CASCADE, primary key on group and type, CHECK allowing only `reminder_24h` and `reminder_2h`). It needs no preflight: the table starts empty and a missing row means "on", which is today's behaviour for every existing group. The scheduler sender reads the table in the `deliveryGate` step; critical notifications (`isCriticalNotification`) never consult it.

- **Application rollback to v0.2.0 needs no flag, capability label or guard predicate.** The v0.2.0 runtime has no code that reads the table and keeps sending reminders to every group. Consequence to know: a reminder switched off by an organizer in v0.3.0 starts arriving again after an application rollback (no data is lost or misread). `scripts/verify-split-rollback.sh`, the capability labels and `split-rollback-contract.test.ts` are unchanged.
- **Migration rollback** `packages/db/rollback/0037_org_notification_settings.sql` refuses while `SELECT EXISTS (SELECT 1 FROM organization_notification_settings WHERE enabled = false)` is true: dropping the table would silently re-enable reminders the organizers switched off. With such rows the schema stays (roll-forward). Removing them is an operator decision after `pg_dump -t organization_notification_settings`, then the rollback in one transaction (`pnpm db:rollback`). Rows with `enabled = true` equal the default and are dropped without effect.

## v0.3.0 ownership transfer and soft group delete: guard extension (Task 21.2.17)

Migration `0039_group_ownership_soft_delete` is additive: a new table `organization_ownership_transfers` (organization CASCADE, `token_hash` SHA-256 hex with UNIQUE and CHECK, `status` limited to `pending`/`accepted`/`cancelled`/`expired` by CHECK, `resolved_at` set exactly when not pending, partial UNIQUE `org_ownership_transfers_pending_uniq` — one pending transfer per group), two nullable columns `organizations.deleted_at` and `organizations.restore_until` (CHECK `organizations_deleted_restore_chk`: both or neither, the window ends after the deletion) and the partial unique index `org_members_one_owner_uniq` on `organization_members (organization_id) WHERE role = 'owner'`.

- **Preflight (required).** The unique index is built on existing rows and fails the migration if any group already has two owner memberships. The application never creates a second owner (owner is set only when a group is created; invites and role changes cannot assign it), but run before Promote: `SELECT organization_id FROM organization_members WHERE role = 'owner' GROUP BY organization_id HAVING count(*) > 1;` — it must return 0 rows. Also `SELECT o.id FROM organizations o LEFT JOIN organization_members m ON m.organization_id = o.id AND m.user_id = o.owner_user_id AND m.role = 'owner' WHERE m.id IS NULL;` should return 0 rows; a mismatch is a data defect to fix by owner decision before the release, not by the migration. The columns start NULL and the table empty.
- **Why the guard.** A runtime without soft delete (v0.2.0) ignores `deleted_at`: a deleted group would reappear to members, booking and payment would reopen and its scheduler would close events and settle split shares — money would change inside the restore window, which D-15 forbids. Web and bot images carry `org.volleytime.group-soft-delete="1"`; `scripts/verify-split-rollback.sh` probes the schema (column `organizations.deleted_at`) and denies a target without the label while `SELECT EXISTS (SELECT 1 FROM organizations WHERE deleted_at IS NOT NULL)` is true (`group-soft-delete rows require compatible web and bot images`). Pending ownership transfers do not need the label: the old runtime ignores the table, keeps `owner_user_id` and the owner membership consistent and cannot accept a transfer; after a roll-forward, accepting re-checks the owner, the recipient and the expiry under the group lock. To make v0.2.0 a rollback target again, the owners restore their deleted groups on the current runtime first (or the operator does it by owner decision, see below).
- **Warning: soft delete is not behind a flag.** Any owner can delete a group as soon as v0.3.0 is live. From the first deletion on, the guard refuses an application rollback to the current production images (`b4186e3`, v0.2.0 runtime without the `group-soft-delete` label) until every deleted group is restored; until then recovery is a roll-forward only.
- **Configuration.** `GROUP_RESTORE_WINDOW_DAYS` (integer 1–365, default 30, read by web at runtime) sets the restore window of new deletions; already deleted groups keep their `restore_until`. It is not wired into Deploy: the owner confirmed the 30-day default (2026-11-10), so v0.3.0 needs no variable; a different value would need its own owner decision and wiring through `scripts/render-production-env.mjs`. The transfer link lifetime is 72 hours (code constant). Ownership transfer links are delivered by the owner (copy in the cabinet); bot notifications about transfers are a follow-up.
- **Permanent purge is not implemented and not enabled.** After the window a deleted group stays deleted (hidden, restore refused with 410 `organization.restore_window_closed`); no job deletes it. Enabling a purge needs a separate owner decision on the financial records (card 21.2.17, item 5); it stays off as an open owner question and is not a step of release task 21.3.1. Note for that work: `audit_log.organization_id` is `ON DELETE CASCADE` today, so a hard delete of the group row would remove its audit trail.
- **Operator restore (owner decision only).** `SELECT id, name, deleted_at, restore_until FROM organizations WHERE deleted_at IS NOT NULL;` lists deleted groups. To bring one back outside the application: `UPDATE organizations SET deleted_at = NULL, restore_until = NULL WHERE id = <id>;` and record it in the release evidence (the application writes `organization.restored` itself; an operator restore has no audit row).
- **Migration rollback** `packages/db/rollback/0039_group_ownership_soft_delete.sql` refuses while `SELECT EXISTS (SELECT 1 FROM organizations WHERE deleted_at IS NOT NULL) OR EXISTS (SELECT 1 FROM organization_ownership_transfers WHERE status = 'pending')` is true: dropping the columns would silently undelete groups, and a pending link would stop working without a trace. Closed transfers are history (also in `audit_log`) and do not block it. With such rows the schema stays (roll-forward). Restoring groups or cancelling pending transfers is an operator decision after `pg_dump -t organization_ownership_transfers` and `SELECT id, deleted_at, restore_until FROM organizations WHERE deleted_at IS NOT NULL`, then the rollback in one transaction (`pnpm db:rollback`).

## v0.3.2 venue hourly price: no flag, no guard extension (Task 21.4.13)

Migration `0040_venue_hourly_price` is additive ([ADR-21-4-13](../../architecture/ADR-21-4-13-venue-hourly-price.md)): nullable `venues.hourly_price integer` (minor units of the group currency) and CHECK `venues_hourly_price_range` (`NULL` or `0…10000000`). It needs no preflight: there is no default, no backfill, and the column is `NULL` in every existing row, so the CHECK holds on production data.

- **Application rollback to `98b60193` (v0.3.1) or `aa8d8f9a` needs no schema rollback, flag, capability label or guard predicate.** Those runtimes read and write `venues` only through Drizzle with explicit column lists: reads ignore `hourly_price`, an INSERT leaves it `NULL`, an UPDATE of other fields keeps a saved price (migration test `venue-hourly-price-migration.integration.test.ts`). The price is reference-only and does not feed event price, cash desk or reports, so no data the old runtime would misread exists; `scripts/verify-split-rollback.sh` and the capability labels are unchanged.
- **Migration rollback** `packages/db/rollback/0040_venue_hourly_price.sql` refuses while `SELECT EXISTS (SELECT 1 FROM venues WHERE hourly_price IS NOT NULL)` is true (a price of `0` counts): prices are entered by organizers by hand and cannot be recovered. With such rows the schema stays (roll-forward). Clearing prices (`UPDATE venues SET hourly_price = NULL`) is an owner decision after `pg_dump -t venues`, and only then the rollback in one transaction (`pnpm db:rollback`).

## v0.4.0 event balance packages: no flag, no guard extension (Task 22.2.1)

Migration `0041_event_balance_packages` is additive ([ADR-22-2-1](../../architecture/ADR-22-2-1-event-balance-packages.md), decision D-18): the new table `event_balance_packages` (catalog managed from Root Admin, with CHECKs, the unique `code` and the partial unique index `event_balance_packages_units_currency_active`), a nullable `event_balance_purchase_requests.package_id` with a `RESTRICT` foreign key, the seed of the three previous packages (`events_10` 10 → 5000, `events_30` 30 → 12000 «popular», `events_100` 100 → 35000 «discount», BYN minor units; `ON CONFLICT (code) DO NOTHING`), and a one-off backfill that links `approved` and `pending` requests to the seeded package whose `(units, amount, currency)` match the request snapshot exactly. Unmatched requests and `rejected`/`cancelled` ones stay `NULL`. It needs no preflight: the foreign key points only at the rows the migration inserts, and the Deploy run creates a validated backup before migrations.

- **Application rollback to v0.3.x needs no schema rollback, flag, capability label or guard predicate** (owner decision 2026-11-19). The previous runtime does not read the table, inserts requests without `package_id` (`NULL`) and sells the packages from its constant. Limitation to expect after such a rollback: the storefront shows the constant's prices, not edits made in Root Admin, and packages created in Root Admin are unavailable; pending requests that carry a `package_id` are approved correctly by the old code from their snapshot. This is acceptable because payment is manual and root sees the request amount before approval. `scripts/verify-split-rollback.sh` and the capability labels are unchanged (migration test `event-balance-packages-migration.integration.test.ts` covers the old insert path on the new schema).
- **Catalog behaviour.** Price, badge, visibility and order change with an optimistic lock (`version`); `units`, `currency` and `code` never change after creation. «Delete» in Root Admin archives a package (no hard delete; the foreign key restricts manual deletes). Changing a price, hiding or archiving a package does not change requests already filed: approval credits the `units` of the request snapshot. Unknown, hidden and archived package codes all answer `409 event_balance.package_unavailable` to organizers. Every catalog change is written to `audit_log` (`entity_type = 'event_balance_package'`, `organization_id` NULL) in the same transaction.
- **Migration rollback** `packages/db/rollback/0041_event_balance_packages.sql` is allowed only while the catalog equals the seed and every request link comes from the backfill. It refuses (`RAISE EXCEPTION`, null-safe `IS DISTINCT FROM` per code) if any of these holds: the table does not have exactly the three seeded codes; any of `units`, `amount`, `currency`, `badge`, `visible`, `archived_at`, `sort_order`, `version` of a seeded package differs from the seed; a request has `package_id` and `created_at` not earlier than the seed moment (`min(created_at)` of the seeded rows), or a linked request's snapshot differs from its package. Then the rollback drops the foreign key, the index, the column and the table, losing only what the backfill restores on re-apply. Otherwise the schema stays (roll-forward). Bypassing the guard is an owner decision after `pg_dump -t event_balance_packages -t event_balance_purchase_requests`, then the rollback in one transaction (`pnpm db:rollback`).
- **Manual check after activation** (read-only): `SELECT code, units, amount, badge, visible, archived_at, version FROM event_balance_packages ORDER BY sort_order;` returns the three seeded rows, and `SELECT status, count(*) FILTER (WHERE package_id IS NOT NULL) AS linked, count(*) AS total FROM event_balance_purchase_requests GROUP BY status;` shows `linked = total` only for requests that matched a seeded package.

## v0.4.0 platform settings: no flag, no guard extension (Task 22.3.1)

Migration `0042_platform_settings` is additive ([ADR-22-3-1](../../architecture/ADR-22-3-1-platform-settings.md), decision D-20): the new table `platform_settings` (one row per registry key: `key` unique with a format CHECK, `value jsonb`, `version >= 1`, `updated_by` → `users` `ON DELETE SET NULL`, timestamps) and the nullable column `organizations.event_balance_unlimited_until` (the exclusive end of a group's unlimited-events window, the start of the day after the last day in Europe/Minsk). It needs no preflight, seed or backfill: with no rows every setting equals the behaviour before 22.3.1 (starting balance 5, no daily limit, 8 bot clicks per 10 s) and the column is `NULL` in every row. The Deploy run creates a validated backup before migrations.

- **Application rollback to v0.3.x needs no schema rollback, flag, capability label or guard predicate.** The previous runtime reads neither the table nor the column (Drizzle with explicit column lists; its group `INSERT` leaves the column `NULL`; migration test `platform-settings-migration.integration.test.ts` covers that path). Limitations to expect after such a rollback: the code defaults apply (starting balance 5, no daily limit, 8 clicks per 10 s) and groups that had unlimited events charge the balance on publication again and stop at an empty balance. Before the rollback run the read-only check `SELECT id, name, event_balance_unlimited_until FROM organizations WHERE event_balance_unlimited_until > now();`, tell the owner, and, if needed, grant balance manually from Root Admin (22.2.2). `scripts/verify-split-rollback.sh` and the capability labels are unchanged.
- **Migration rollback** `packages/db/rollback/0042_platform_settings.sql` refuses (`RAISE EXCEPTION`) if **any** row exists in `platform_settings` or **any** organization has `event_balance_unlimited_until IS NOT NULL`, even an expired date: the values were entered by root and restoring them by hand is an owner decision (their history is in `audit_log`). Otherwise it drops the column and the table. Bypassing the guard is an owner decision after `pg_dump -t platform_settings` and `SELECT id, event_balance_unlimited_until FROM organizations WHERE event_balance_unlimited_until IS NOT NULL;`, then the rollback in one transaction (`pnpm db:rollback`).
- **Behaviour.** Settings are read through a 30 s process cache (a read error means defaults and is cached for 5 s); the bot reads `GET /api/internal/bot/settings` (internal secret, `bot.*` keys only) through its own 30 s snapshot, so a change reaches the bot within about a minute. The daily limit (`events.maxPublishedPerDay`) counts `published`, `closed` and `finished` events starting on one calendar day of the group's time zone, under a per-(group, day) advisory lock taken regardless of `EVENT_BALANCE_ENFORCED`; the unlimited window does not lift it. Publishing during an active unlimited window writes no ledger row, so such events are found from the `event_balance.unlimited_*` audit records and the absence of a `spend` row.
- **Bot image.** The bot bundles `@volley-time/shared` and `zod` (`tsup` `noExternal`); `pnpm-lock.yaml` changed only by `zod` for `packages/shared` and the workspace link `@volley-time/shared` for `apps/bot` (owner permission 2026-11-20). The runtime image is unchanged apart from the bundle.
- **Manual check after activation** (read-only): `SELECT key, value, version FROM platform_settings ORDER BY key;` returns no rows until root saves a setting (then one row per changed key, `version` growing by one per change), and `SELECT action, count(*) FROM audit_log WHERE entity_type = 'platform_setting' OR action LIKE 'event_balance.unlimited_%' GROUP BY action;` shows one `platform_setting.updated` per changed key and one `event_balance.unlimited_*` record per unlimited change.

## Email: SMTP of the owner's domain (Task 29.1.4, decision D-35)

Email (the sign-in code, later support replies) is sent through the SMTP server of the owner's own domain; Unisender is not used and its driver is removed (owner decision 2026-11-30, [decision log](../decisions/2026-10-12-reference-v3-decisions.md#d-35)). No schema change and no flag: application rollback to the previous release needs nothing special.

**Variables.** All are repository secrets except `EMAIL_DRIVER`, which is a nonsecret repository variable. The Deploy step «Prepare production env» passes them and `scripts/render-production-env.mjs` writes them into `.env.production` (web receives them through `env_file: .env`). The password is never stored in the database; Root Admin only shows the status «SMTP подключён» (`integrations.smtp`), which is true only when `EMAIL_DRIVER=smtp` and the whole set below is valid.

| Name                | Meaning                                                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EMAIL_DRIVER`      | `smtp` in production. `console` (default of the renderer) sends nothing and logs only a masked line (no code, subject or body); sign-in codes are not delivered: only until SMTP is connected |
| `SMTP_HOST`         | SMTP server host name                                                                                                                                                                         |
| `SMTP_PORT`         | `465` (implicit TLS) or `587` (STARTTLS)                                                                                                                                                      |
| `SMTP_TLS`          | `implicit` or `starttls` (STARTTLS is required, no plaintext fallback); `none` exists only outside production for a local receiver                                                            |
| `SMTP_USER`         | login                                                                                                                                                                                         |
| `SMTP_PASSWORD`     | password; must not contain `$` (Compose `env_file` interpolation: the renderer refuses it)                                                                                                    |
| `SMTP_FROM_ADDRESS` | sender address, for example `no-reply@<domain>`; the domain must be the one with SPF/DKIM/DMARC below                                                                                         |
| `SMTP_FROM_NAME`    | optional sender name, for example `Volley Time`                                                                                                                                               |
| `SMTP_REPLY_TO`     | optional Reply-To address                                                                                                                                                                     |

**Rollout.** Set the secrets first, then the variable `EMAIL_DRIVER=smtp`, then Deploy a **new** `prod` SHA (the values take effect only with a new Deploy, as for the other flags). The renderer fails before writing anything when `EMAIL_DRIVER=smtp` has a missing key (only key names are printed). Web also checks the settings at start: in production an unset `EMAIL_DRIVER`, `memory`, an unknown driver or an incomplete or invalid `smtp` set stops the process with a message naming the variables (never their values); an explicit `console` starts with a warning. Rollback of the email change: unset `EMAIL_DRIVER` in the repository variables (renders `console`; sign-in codes appear in the web log until SMTP is fixed) and Deploy again, or Deploy the previous `prod` SHA.

**Outbound access.** The VPS must reach `SMTP_HOST` on the chosen port (465 or 587; port 25 is often blocked and is not used).

**DNS of the sender domain** (the domain of `SMTP_FROM_ADDRESS`):

- **SPF** — one TXT record on the domain that authorises the SMTP server, for example `v=spf1 ip4:<SMTP server IP> -all` (or the `include:` of the mail provider). A domain has exactly one SPF record.
- **DKIM** — the **SMTP server signs** outgoing mail (key pair on the mail server or provider); the application does not sign and holds no DKIM private key (decision D-35 keeps secrets minimal in the app environment). Publish the public key as TXT `<selector>._domainkey.<domain>` exactly as the mail server prints it.
- **DMARC** — TXT `_dmarc.<domain>`: start with `v=DMARC1; p=none; rua=mailto:<mailbox of the owner>`, read the aggregate reports for a couple of weeks, then tighten to `p=quarantine`. Alignment: the `From` domain must match the SPF envelope domain or the DKIM `d=` domain.
- Reverse DNS (PTR) of the SMTP server IP resolves to its host name.

**Smoke (after Deploy, with real mail):**

1. Root Admin → Settings shows «SMTP подключён» (integrations).
2. `docker compose logs web` after start has no `[config]` line about email.
3. Request a sign-in code on the web login for a mailbox you control outside the domain (for example a Gmail address): the letter arrives within a minute, from the configured name and address, with the 6-digit code.
4. In the received message open the original headers: `Authentication-Results` shows `spf=pass`, `dkim=pass`, `dmarc=pass`. A fail points to the DNS record above.
5. A wrong `SMTP_PASSWORD` shows in the log only as `Email delivery failed (auth)`; the log never contains the password, the code or the recipient. Record the result as release evidence.

## Support attachments: private bucket (Task 29.1.3)

Support tickets carry up to 3 images (PNG, JPEG, HEIC, 10 MB each) and a context snapshot. Files live in a **private** S3-compatible bucket at the same provider as backups but **separate from the backup bucket** (owner decision 2026-12-01); the database stores only metadata. Migration `0057_support_attachments` is additive: the table `support_attachments` and the nullable `support_tickets.context`. The previous runtime reads neither, so **application rollback needs no schema rollback, flag or guard predicate**. The migration rollback `packages/db/rollback/0057_support_attachments.sql` refuses while any attachment row or any ticket context exists (the row is the only link to its object in the bucket); bypassing it is an owner decision after `pg_dump -t support_attachments -t support_tickets` and emptying the bucket.

**Variables** (all repository secrets; the Deploy step «Prepare production env» passes them, `scripts/render-production-env.mjs` writes them, web reads them through `env_file: .env`). Set all five or none: with none, attachments are off (`POST /api/support/uploads` answers `503 support.attachments_unavailable`, tickets work, web logs one warning at start); a partial set fails the renderer before writing (key names only). Web never logs the values.

| Name                           | Meaning                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `SUPPORT_S3_ENDPOINT`          | provider origin, `https://…` without a path; objects are addressed path-style |
| `SUPPORT_S3_REGION`            | region of the bucket as the provider names it (used in the SigV4 signature)   |
| `SUPPORT_S3_BUCKET`            | the attachments bucket name (not the backup bucket)                           |
| `SUPPORT_S3_ACCESS_KEY_ID`     | access key of a service account limited to this bucket                        |
| `SUPPORT_S3_SECRET_ACCESS_KEY` | its secret; must not contain `$` (Compose `env_file` interpolation)           |

**Provisioning (owner):**

1. Create the bucket with **private** access (no public read, no listing for anonymous users), versioning off.
2. Create a separate service account/key for this bucket only, with the minimum rights: `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` on `arn:…:<bucket>/support/*` (or the provider equivalent «object read/write» on this bucket). No bucket administration and no access to the backup bucket. Without `ListBucket` a missing object answers 403, which the application treats as «not uploaded».
3. CORS on the bucket so the Mini App and the cabinet can upload directly: allowed origin `https://<DOMAIN>` (the `WEB_URL` origin; the Mini App is served from the same origin), methods `PUT` and `GET`, allowed headers `content-type`, exposed headers `etag`, max age 3600.
4. Lifecycle (recommended): none is required — the scheduler step `support.uploads_cleanup` removes uploads never attached within an hour. Attached files are kept while their ticket exists. The bucket is **not** part of the nightly database backup; if the owner wants copies, enable the provider's replication or a separate backup for this bucket.
5. Add the five secrets, then Deploy a **new** `prod` SHA (values take effect only with a new Deploy).

**How it works.** `POST /api/support/uploads` checks type and size and returns a 5-minute SigV4 PUT link (content type and length are signed). When the message is sent, the server checks its own upload: `HEAD` size must match, the first 16 bytes must be a PNG, JPEG or HEIF signature of the declared type (otherwise the object is deleted). Reading uses 10-minute signed GET links with `response-content-disposition: attachment` and the verified `response-content-type`; `X-Content-Type-Options` cannot be set through a signed S3 link, the protection is the verified type, the attachment disposition and the bucket's own origin. Attachments of internal notes are never returned to users or through the email link.

**Smoke after Deploy:** `docker compose logs web | grep '\[support\]'` prints nothing (a line means missing keys); in the Mini App or with `curl` as a signed-in test user `POST /api/support/uploads` with `{"contentType":"image/png","size":<bytes>}` returns `uploadUrl`; a `PUT` of a real PNG to it with the returned `Content-Type` answers 200 (a CORS error in the browser means step 3); creating a ticket with `attachments: [id]` returns the attachment with a `url` that downloads the file. An unattached test upload disappears from the bucket within about an hour.

## Path B — GHCR (explicit manual alternative)

Use only after immutable-SHA pulls and registry authentication/reachability are verified. Dispatch **Deploy** on `prod` with `deployment_mode=ghcr`. Runner build/push and Git bundle delivery remain source-gated.

The GHCR helper shares the activation lock. Before backup/mutation it requires healthy live web/bot/public health, current manifest, local old images and server checkout to agree, and staged env to be byte-identical to live env. It does not rotate env or repair a partial candidate manifest. It verifies the exact fast-forward bundle, validates backup, snapshots old manifest/history, pulls candidate images through a temporary manifest, advances Git before migration, and starts only web/bot with `--no-build`. Candidate readiness has bounded retries (24 × 5 seconds by default); detached Compose startup alone is not success.

Before bundle fetch, backup or pull, GHCR also reconciles `.deploy/image-bundle-phase`. An absent marker or exact `smoke-passed` marker for the current healthy image release permits advancement. A historical completed image marker requires an exact current `activated` GHCR marker, matching healthy checkout/manifest/runtime and image→GHCR ancestry. Unfinished phases (including `verified`/`loaded`), malformed/unknown markers and mismatched histories stop without backup, pull or Git advancement. Healthy old containers alone do not prove an interrupted image operation finished.

Each GHCR attempt is reserved atomically under `.deploy/incoming/ghcr-FULL_SHA/`, including its helpers, bundle and private env. Existing same-SHA staging is refused. Uploads cannot replace shared helpers or another attempt's files while that attempt holds the activation lock; normal/recovery SSH access remains independent.

Controlled migration/start/readiness failures run the same quiescent split guard before restoring old Git/manifest/history and verifying exact old health; old env remains intact. Incompatible downgrade/query failure retains current source/config/history, with captured compatible runtime recovery or a reviewed roll-forward checkpoint. Reserved timeout/interruption exit codes require manual recovery audit. Existing per-SHA snapshots reject blind same-SHA reuse. External smoke uses the shared workflow smoke; GHCR production acceptance must explicitly retain synthetic auth/forgery/cleanup evidence and must not be inferred from a basic health-only run.

After verified eligible `activated` phase, explicit rollback uses:

```bash
cd /opt/volleytime
bash .deploy/incoming/ghcr-FULL_CANDIDATE_SHA/scripts/deploy-ghcr-manual.sh rollback FULL_CANDIDATE_SHA
```

This restores snapshotted source/manifest/history and restarts locally available old images without a build or pull. Inspect `.deploy/ghcr-manual-phase`, private per-SHA snapshots, PID/lock, schema and exact health on any ambiguous failure. Reachability, real image pulls and this rollback remain unvalidated in production by local fixtures.

## Production acceptance and evidence

Historical `v0.1.4` evidence covers exact HTTPS health, healthy containers, polling, release-local backup/isolated restore and controlled rollback/redeploy. Published `v0.1.5` bot-identity evidence remains separate. Neither proves Task 9.8.10 rollout.

After controlled deployment, save a new evidence record under `docs/operations/qa/` containing the successful Actions run and exact source SHA, server Git SHA, all three image tags/labels, live web/bot and public health SHA, healthy DB, validated backup created before migration, runtime smoke and synthetic-session cleanup. On failure, record actual phase and recovery result without declaring release success.

Only after successful runtime smoke perform [manual Telegram QA](../qa/telegram-miniapp-checklist.md) on test accounts/organization, including Mini App/BotFather/deeplink/initData and organizer/player flows. Tasks 8.7.2/8.8.11 remain separate. Tag/Release `v0.1.6` requires separate user acceptance of Telegram/pilot evidence; do not rewrite published tags. S3 upload/retention/restore, external Sentry/UptimeRobot, repaired webhook ingress and a week of real trainings remain separate R0 acceptance gates.
