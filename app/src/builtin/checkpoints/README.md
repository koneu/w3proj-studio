# Checkpoints

Extension `w3.checkpoints`. Packs the project into build/checkpoints now and then, so a slip costs minutes at most; a checkpoint can be restored.

## Data
Reads the whole project when packing; writes packed maps under build/checkpoints (recovered ones to recovered/). Restoring replaces project files from the pack. Settings control the interval, count and size. Recovered checkpoints (build/checkpoints/recovered) count toward the number kept and are pruned with the others, oldest first; one being restored stays.

A packed map holds neither `.w3proj/` (pathing overrides, formats, settings; not derived/, replaced-scripts/, extensions/) nor `unnamed/` (a campaign chapter's too). Each checkpoint copies them to `<checkpoint>.extra/` beside the pack (plain files, a `.complete` marker written last); the size shown counts them, pruning removes them with the pack, a restore puts them back (files made after the checkpoint are removed). A pack that can't be completed with them fails, and the failed one is removed. An older checkpoint without the folder restores the map only, with a note. A failing automatic checkpoint warns each time ("Don't show again this session" mutes it).

The Checkpoints view (side bar) lists them with size and what changed since the one before (files changed, added, removed; each checkpoint is unpacked into build/checkpoints/.scratch for it, once per session). Compare unpacks the checkpoint and the project as packed now into build/checkpoints/.compare and lists the files that differ; each opens the Source Control diff (`w3:diff:@dir=…`, text and trigger/object summaries, binary files by size).

## Contributes
- Commands (5): w3.checkpoints.create, w3.checkpoints.restore, w3.checkpoints.compare, w3.checkpoints.show, w3.checkpoints.newest
- View: w3.checkpoints.list (container checkpoints)
- MCP tools (3): list_checkpoints, create_checkpoint, restore_checkpoint
- Settings (4): checkpoints.enabled, checkpoints.intervalMinutes, checkpoints.keep, checkpoints.maxMegabytes
- Needs: w3.mapProject

Full list: `extension.json` in this folder.
