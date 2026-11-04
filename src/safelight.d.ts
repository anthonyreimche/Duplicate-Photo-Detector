// Minimal type surface SafeLight exposes to this extension. An external
// extension repo is outside the main tsconfig, so this can't import "@/..." — it
// vendors the shapes it needs. These mirror the core types in
// src/catalog/types.ts and src/extensions/types.ts; only the fields this
// extension actually touches are declared.

// ── Catalogue data ────────────────────────────────────────────────────────────

export type ColorLabel = "none" | "red" | "yellow" | "green" | "blue" | "purple";
export type FlagStatus = "none" | "pick" | "reject";

export interface ExifData {
  cameraMake?: string;
  cameraModel?: string;
  dateTimeOriginal?: string; // "YYYY:MM:DD HH:MM:SS"
  [key: string]: unknown;
}

export interface CatalogPhoto {
  id: string;
  filename: string;
  relPath: string;
  folder: string;
  thumbnailBlob: Blob | null;
  thumbnailUrl: string | null;
  width: number;
  height: number;
  fileSize: number;
  mimeType: string;
  rating: number;
  colorLabel: ColorLabel;
  flag: FlagStatus;
  keywords: string[];
  dateCreated: number; // epoch ms
  dateImported: number;
  exif: ExifData;
  decodeError?: string;
  /** Set on a virtual copy: the id of the photo it copies. */
  copyOf?: string;
  // …other fields exist in core but aren't used here.
  [key: string]: unknown;
}

// ── Zustand-ish store handles ────────────────────────────────────────────────

export interface StoreApi<T> {
  (): T;
  <U>(selector: (state: T) => U): U;
  getState(): T;
  setState(partial: Partial<T> | ((s: T) => Partial<T>), replace?: boolean): void;
  subscribe(listener: (state: T, prev: T) => void): () => void;
}

export type StateCreator<T> = (
  set: (partial: Partial<T> | ((s: T) => Partial<T>), replace?: boolean) => void,
  get: () => T,
) => T;

export interface CatalogStoreState {
  photos: CatalogPhoto[];
  selectedIds: Set<string>;
  activePhotoId: string | null;
  applyFlag(ids: string[], flag: FlagStatus): Promise<void>;
  setFlag(id: string, flag: FlagStatus): Promise<void>;
  select(id: string): void;
  selectAll(ids?: string[]): void;
  deselectAll(): void;
  setActivePhoto(id: string | null, options?: { broadcast?: boolean }): void;
  removePhotos(ids: string[]): Promise<void>;
}

// ── Contributions this extension registers ───────────────────────────────────

export interface GridFilterContribution {
  id: string;
  test(photo: CatalogPhoto): boolean;
  onClear?(): void;
}

export interface LibrarySortContribution {
  id: string;
  label: string;
  compare(a: CatalogPhoto, b: CatalogPhoto): number;
}

export interface KeyActionContribution {
  id: string;
  label: string;
  category?: "General" | "Develop" | "Library";
  defaultCombo: string;
  handler(): void;
}

export interface PanelContribution {
  id: string;
  title: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  component: (...args: any[]) => any;
  slot?: "develop-right" | "develop-left" | "none";
  order?: number;
  defaultDock?: {
    module: "library" | "develop";
    direction: "left" | "right";
    order?: number;
    width?: number;
    height?: number;
  };
}

export type SettingsField =
  | { key: string; label: string; hint?: string; type: "boolean"; default: boolean }
  | {
      key: string;
      label: string;
      hint?: string;
      type: "number";
      default: number;
      min?: number;
      max?: number;
      step?: number;
    }
  | {
      key: string;
      label: string;
      hint?: string;
      type: "select";
      default: string;
      options: { value: string; label: string }[];
    };

export interface SettingsContribution {
  title?: string;
  fields: SettingsField[];
  order?: number;
  keywords?: string[];
}

// ── The API handed to activate() ─────────────────────────────────────────────

/** A React component from the shared core UI kit (api.ui). Props vary per control. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ComponentType = (...args: any[]) => any;

export interface SafelightAPI {
  version: 1;
  extensionId: string;
  /** The app's React instance — use this, never a bundled copy. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  react: any;
  registerPanel(c: PanelContribution): void;
  registerGridFilter(c: GridFilterContribution): void;
  registerLibrarySort(c: LibrarySortContribution): void;
  registerKeybinding(c: KeyActionContribution): void;
  registerSettings(c: SettingsContribution): void;
  settings: {
    get<T>(key: string, fallback: T): T;
    set(key: string, value: unknown): void;
    onChange(cb: (key: string, value: unknown) => void): () => void;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  components: Record<string, any>;
  ui?: {
    Button: ComponentType;
    Select: ComponentType;
    TextInput: ComponentType;
    NumberInput: ComponentType;
    TextArea: ComponentType;
    Toggle: ComponentType;
    SegmentedControl: ComponentType;
    Field: ComponentType;
    Section: ComponentType;
    Card: ComponentType;
    Badge: ComponentType;
    ProgressBar: ComponentType;
    Row: ComponentType;
    Stack: ComponentType;
    tokens: Record<string, string>;
    confirmDialog(options: {
      title: string;
      message: string;
      confirmLabel?: string;
      cancelLabel?: string;
      variant?: "default" | "danger";
    }): Promise<boolean>;
  };
  stores: {
    create<T>(initializer: StateCreator<T>): StoreApi<T>;
    useCatalogStore: StoreApi<CatalogStoreState>;
    [key: string]: unknown;
  };
  navigation: { goTo(module: "library" | "develop"): void };
  preferences: { open(sectionId?: string): void; close(): void; toggle(): void };
  keybindings: { getBinding(actionId: string): string };
}

export interface ExtensionModule {
  activate(api: SafelightAPI): void;
  deactivate?(): void;
}
