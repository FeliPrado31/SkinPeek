# How we work

Commits, pull requests, code and docs are written in English.

We use [trunk-based development](https://dora.dev/capabilities/trunk-based-development/). `master` should always be ready to deploy.

1. Branch off `master` for a single small change. Ideally the branch lives for a few hours, and a day at most.
2. Open a pull request. The tests run by themselves (`npm test`, no token or network needed).
3. Once they pass, use "Squash and merge" and delete the branch.
4. If `master` breaks, fixing it comes before anything else. If the fix isn't quick, revert the change.

Keep at most three active branches.

## Urgent fixes

Start the pull request title with `hotfix:`, or use GitHub's "Revert" button. The metrics use that title to know that the previous deployment failed.

## Dependencies

Dependabot opens a pull request when a new version comes out: daily for npm, weekly for Docker and GitHub Actions. The tests run the whole bot against a fake Discord and a fake Riot, so they catch updates that break it. For major versions, read the release notes too.

## Metrics

Every Monday, the "DORA" workflow calculates the [DORA metrics](https://dora.dev/guides/dora-metrics) of the last 30 days from the production deployments registered in GitHub. The report is in the summary of each run. Use it to see whether we improve, not as a target.
