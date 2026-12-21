# GitHub branches

Keep only `main` long-lived. Create short-lived branches from current origin/main and review with a pull request to main. Delete the topic branch after integration and retain deployment identities as annotated tags. Never force-push main.

The AWS staging environment has its own release process. It does not require a permanent GitHub staging branch for manually uploaded artifacts. Recheck build settings before enabling any Git-connected publishing.

The [old branch inventory](../archive/gv-git-022/previous-branches.md) is historical. For retired work use the private GV-GIT-022 inventory and verified bundle. Recover a specific commit on a local review branch, compare with main and bring across only reviewed changes. Do not restore expired CI or secrets.
