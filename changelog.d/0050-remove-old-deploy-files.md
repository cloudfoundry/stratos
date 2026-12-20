[BugFixes]
- The server exits with code 0 after a normal stop. It used code 1, so Kubernetes showed the stopped pod as failed.

[Chores]
- The build files of the old Kubernetes images are gone: the separate UI, backend, MariaDB, PostgreSQL and config-init images, their base images, and the scripts that built, listed and scanned them. They could no longer be built; the Helm chart uses the images that each release publishes.
- A nightly GitHub Actions workflow runs the security audit. GitHub Actions now does all of the project's automated work: the Concourse pipelines in `ci` and `deploy/ci` and the Travis configuration are gone.
