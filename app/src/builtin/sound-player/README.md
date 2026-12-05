# Sound Player

Extension `w3.soundPlayer`. The editor a .wav, .mp3, .flac or .ogg file opens in, in any project: format facts read from the
file (length, sample rate, channels, size), Play/Pause, Stop, a seek bar and a loop toggle. "Open With..." still offers the
Binary Viewer.

## Data
Reads the opened file; writes nothing. Plays through the same path as the Sound Editor (lib/audio/preview.ts: an audio
element on an object URL, at the preview sound volume, muted under W3PROJ_MUTE=1); no decoder of its own.

## Contributes
- Editors (1): w3.soundPlayer

Full list: `extension.json` in this folder.
