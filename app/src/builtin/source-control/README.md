# Source Control

Extension `w3.sourceControl`. Git for the open project: changes, side-by-side diff, commit, discard, history (with Revert Commit and Take This Version of a file), branches, push and pull. A merge or pull that changed map/triggers/ runs Check Trigger Tree and says what it found. Project: Set Up Git Merge installs the merge driver for unpacked maps (`w3proj git-setup`); the entries a merge left in conflict are listed in the Problems view (Merge Conflicts) with Take Current / Take Incoming, and Stage Files when none is left.

## Data
Reads the project's git repository and working files for diffs (JSON, text, blob changes); writes through git commands (commit, checkout, merge, push, pull).

## Contributes
- Commands (12): w3.scm.show, w3.scm.refresh, w3.scm.diff, w3.scm.diffActive, w3.scm.commit, w3.scm.discardAll, w3.scm.branch, w3.scm.merge, and 4 more
- Views (2): w3.scm.changes, w3.scm.history
- Editors (1): w3.diff

Full list: `extension.json` in this folder.
