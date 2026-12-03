import assert from "node:assert/strict";
import { test } from "node:test";
import { pickerKey, soundPlayer } from "./filepicker";

test("a sound label whose file arrives after Stop or another Play doesn't play, and its object URL is freed", async () => {
  // The map brings a sound table naming two labels' files; the files' reads are held until let go.
  const slk = 'ID;PWXL;N;E\nC;Y1;X1;K"SoundName"\nC;X2;K"FileNames"\nC;Y2;X1;K"First"\nC;X2;K"war3mapImported\\first.wav"\nC;Y3;X1;K"Second"\nC;X2;K"war3mapImported\\second.wav"\nE\n';
  const held = new Map<string, () => void>();
  const w3 = {
    workspace: {
      files: () => ["map/UI/SoundInfo/Test.slk", "map/war3mapImported/first.wav", "map/war3mapImported/second.wav"].map((path) => ({ path, size: 1, modified: 1 })),
      readBytes: async (path: string) => {
        if (path.endsWith(".slk")) return new TextEncoder().encode(slk);
        await new Promise<void>((r) => held.set(path, r));
        return new Uint8Array([1, 2, 3]);
      },
    },
    game: { readText: async () => { throw new Error("no game folder"); } },
  } as never;
  const revoked: string[] = [];
  const revoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (u: string) => { revoked.push(u); revoke(u); };
  const made: { src: string; played: boolean; paused: boolean }[] = [];
  const audio = (src: string) => {
    const a = { src, played: false, paused: false };
    made.push(a);
    return { muted: false, play: async () => { a.played = true; }, pause: () => { a.paused = true; } } as unknown as HTMLAudioElement;
  };
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r)); };
  try {
    const player = soundPlayer(w3, Math.random, audio);
    // Stop while the file is read.
    const stopped = player.play("First");
    await settle();
    player.stop();
    held.get("map/war3mapImported/first.wav")!();
    await stopped;
    assert.equal(made.length, 1);
    assert.equal(made[0].played, false, "the sound stopped before its file came doesn't play");
    assert.deepEqual(revoked, [made[0].src]);
    // Two Plays, the first's file arriving last: only the second plays.
    held.clear();
    const first = player.play("First");
    await settle();
    const second = player.play("Second");
    await settle();
    held.get("map/war3mapImported/second.wav")!();
    await second;
    const b = made[1];
    held.get("map/war3mapImported/first.wav")!();
    await first;
    const a = made[2];
    assert.equal(b.played, true, "the later Play's sound plays");
    assert.equal(a.played, false, "the earlier one, arriving after it, doesn't");
    assert.ok(revoked.includes(a.src));
    // Control: Stop still stops the one playing.
    player.stop();
    assert.equal(b.paused, true);
  } finally {
    URL.revokeObjectURL = revoke;
  }
});

test("picker keys: arrows move within the rows, Enter chooses, Escape cancels", () => {
  assert.deepEqual(pickerKey("ArrowDown", 0, 3), { kind: "move", active: 1 });
  assert.deepEqual(pickerKey("ArrowDown", 2, 3), { kind: "move", active: 2 });
  assert.deepEqual(pickerKey("ArrowUp", 0, 3), { kind: "move", active: 0 });
  assert.deepEqual(pickerKey("ArrowUp", 2, 3), { kind: "move", active: 1 });
  assert.deepEqual(pickerKey("ArrowDown", 0, 0), { kind: "move", active: 0 });
  assert.deepEqual(pickerKey("Enter", 1, 3), { kind: "choose" });
  assert.deepEqual(pickerKey("Escape", 1, 3), { kind: "cancel" });
  // Typing is left to the search box; Enter on a focused button presses it.
  assert.equal(pickerKey("a", 0, 3), null);
  assert.equal(pickerKey("Enter", 0, 3, true), null);
});
