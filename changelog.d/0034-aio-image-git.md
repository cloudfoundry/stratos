[Breaking Changes]
- The all-in-one Docker image is built on Alpine 3.25 instead of Debian 12. It is less than half the size and has fewer known vulnerabilities. An image built `FROM` it installs packages with `apk` instead of `apt-get`, and its shell is `sh`, not `bash`.

[BugFixes]
- The all-in-one Docker image contains `git`, so an application can be deployed from a Git repository. Before, the clone failed because the image had no `git`.

[Chores]
- Pull requests that change the all-in-one image build it and check that it holds the programs the backend runs. `deploy/all-in-one/check-image.sh` runs the same check locally.
