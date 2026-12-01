// What one open Object Editor tab shares between its parts (index.ts's resolve and the modules it is cut into: the
// list, the field rows, the value editors, the detail view, the save). index.ts makes one per tab; the variables that
// change (the selection, the filters, the game data once it is read) are getters and setters over the tab's own.

import type { EditorDocument, W3Api } from "../../extensions/api";
import type { ObjectsService } from "../../extensions/services";
import type { TextCodec } from "../../lib/formats/codepage";
import type { GameplayLimits } from "../../lib/objects/constlimits";
import type { FieldMeta, KindData } from "../../lib/objects/metadata";
import type { EditorType } from "./fields";
import type { soundPlayer } from "./filepicker";
import type { ObjectConflict } from "./merge";
import type { ObjectLedger, Touched } from "./objectledger";
import type { Obj } from "./objectlist";
import type { campaignObjects, iconLoader, imageLoader } from "./service";
import type { KINDS } from "./shared";
import type { WtsSession } from "./wtssession";

// Mirrors w3proj::objdata's JSON (format "w3proj.objects/1").
export interface ObjectFile { format: string; version: number; original: Obj[]; custom: Obj[] }
export const FORMAT = "w3proj.objects/1";

export type CampaignObjects = NonNullable<Awaited<ReturnType<typeof campaignObjects>>>;

export interface EditorState {
  // The extension's and the tab's.
  readonly w3: W3Api;
  readonly el: HTMLElement;
  readonly doc: EditorDocument;
  readonly objects: ObjectsService;
  readonly icons: ReturnType<typeof iconLoader>;
  readonly images: ReturnType<typeof imageLoader>;
  readonly sounds: ReturnType<typeof soundPlayer>;
  /** The kind's extension (w3u, …) and its labels. */
  readonly kind: string;
  readonly kindInfo: (typeof KINDS)[number] | undefined;
  /** Whether the kind's fields carry levels and data pointers (OPT_INTS). */
  readonly optInts: boolean;
  /** The object data as the editor holds it (main and Skin file merged). */
  readonly file: ObjectFile;
  readonly ledger: ObjectLedger<Obj>;
  /** The string table and its path. */
  readonly wts: WtsSession;
  readonly hasWts: boolean;
  readonly wtsPath: string;
  readonly wtsName: string;
  readonly codec: TextCodec;
  /** A chapter map's campaign's objects of this kind, or why they can't be read. */
  readonly campaign: CampaignObjects | null;
  readonly campaignError: string | null;
  /** Objects changed both here and outside, by objectKey. */
  readonly conflicts: Map<string, ObjectConflict>;
  /** Folded multi-selection blocks ("same" / "different"). */
  readonly foldedBlocks: Set<string>;

  // What changes.
  /** The game's data of the kind; null until read (or without a game install). */
  kd: KindData | null;
  /** UnitEditorData's value types; null until read. */
  editorTypes: Map<string, EditorType> | null;
  /** The anchor (single selection, Shift+click range start), and all selected objects. */
  selected: Obj | null;
  selection: Set<Obj>;
  /** Objects in list order (for Shift ranges and ordered multi views). */
  visible: Obj[];
  filter: string;
  fieldFilter: string;
  modifiedOnly: boolean;
  outsideOnly: boolean;
  sortByName: boolean;
  gameplayLimits: GameplayLimits;
  /** Set when the editor is closed. */
  readonly closed: boolean;

  // The elements made once.
  readonly listEl: HTMLElement;
  readonly detailEl: HTMLElement;
  readonly fieldSearch: HTMLInputElement;
  readonly search: HTMLInputElement;
  readonly status: HTMLElement;

  // What the tab does.
  trigRef(v: unknown): number | null;
  resolveStr(v: unknown): string | null;
  baseName(o: Obj): string;
  nameOf(o: Obj): string;
  labelOf(o: Obj, name: string, resolve: (v: string) => string | null): string;
  campaignOf(o: Obj): Obj | undefined;
  campaignName(o: Obj): string;
  campaignStr(v: unknown): string | null;
  campaignListed(): Obj[];
  inheritedOf(o: Obj, f: FieldMeta, level: number): number | string | undefined;
  standardOf(base: string): Obj;
  overrideOf(co: Obj): Obj;
  isUntouched(o: Obj): boolean;
  select(o: Obj | null): void;
  markDirty(touched?: Touched<Obj>): void;
  renderDetail(): void;
  renderList(): void;
  removeSelection(): Promise<void>;
  failed(e: unknown): void;
}
