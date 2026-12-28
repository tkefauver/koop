/**
 * The API that Koop plugins are written against.
 *
 * A plugin is a folder with a `manifest.ts` (what it is, loaded at startup) and an
 * `index.ts` (what it does, loaded only while the plugin is enabled). Everything a
 * plugin can reach comes through the {@link PluginContext} passed to `activate`.
 *
 * **Experimental:** while {@link API_VERSION} is 0, any Koop release may change this API.
 *
 * @packageDocumentation
 */

/** Version of this API. A plugin whose manifest names another version isn't loaded. */
export const API_VERSION = 0;

// ---------------------------------------------------------------- manifest

/** Where Koop is running. */
export type Platform = 'web' | 'electron' | 'ios' | 'android';

/**
 * Where a setting's value lives. `synced` values are shared by all of the user's
 * devices; `device` values stay on this one.
 */
export type SettingScope = 'synced' | 'device';

/** Fields every kind of setting has. */
export interface SettingBase {
  /** Shown next to the control. */
  label: string;
  /** Optional explanation shown under the control. */
  description?: string;
  scope: SettingScope;
}
/** An on/off switch. */
export interface BooleanSetting extends SettingBase {
  type: 'boolean';
  default: boolean;
}
/** A whole number, kept within `min` and `max`. */
export interface NumberSetting extends SettingBase {
  type: 'number';
  default: number;
  min?: number;
  max?: number;
}
/** A line of text. */
export interface TextSetting extends SettingBase {
  type: 'text';
  default: string;
  placeholder?: string;
}
/** One choice from a list. */
export interface SelectSetting extends SettingBase {
  type: 'select';
  default: string;
  options: { value: string; label: string }[];
}
/** A setting Koop shows in the Plugins screen. The form is generated from this. */
export type SettingDefinition = BooleanSetting | NumberSetting | TextSetting | SelectSetting;
/** The value of any setting. */
export type SettingValue = boolean | number | string;

/** Describes a plugin. Kept separate from its code so Koop can list plugins without running them. */
export interface PluginManifest {
  /** Unique and permanent: settings are stored under it. Must match the folder name; lowercase letters, digits and dashes. */
  id: string;
  name: string;
  /** One or two sentences for the Plugins screen. */
  description: string;
  /** SVG path data for a 24×24 icon, for example one from `@mdi/js`. */
  icon: string;
  version: string;
  /** The {@link API_VERSION} the plugin was written for. */
  apiVersion: number;
  /** Platforms the plugin works on. Default: all. */
  platforms?: Platform[];
  /** Whether the plugin is on until the user decides. Default: false. */
  enabledByDefault?: boolean;
  /** Settings by key. */
  settings?: Record<string, SettingDefinition>;
}

// ---------------------------------------------------------------- notes

/** How often a reminder repeats. */
export type Repeat = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';

/** A note's reminder. Times are milliseconds since 1970. */
export interface Reminder {
  /** When it fires next. */
  at: number;
  /** Repeat unit; with `every` it means "every N days/weeks/months/years". */
  repeat: Repeat;
  /** Interval for `repeat`. Default: 1. */
  every?: number;
  /** Weekly repeats only: weekdays it fires on (0 = Sunday … 6 = Saturday). */
  days?: number[];
  /** No occurrences after this time. */
  until?: number;
  /** The first occurrence. */
  start?: number;
}

/** A checklist item. */
export interface NoteItem {
  readonly id: string;
  readonly text: string;
  readonly checked: boolean;
  /** Nesting depth; 0 is the top level. */
  readonly indent: number;
}

/** A label. */
export interface NoteLabel {
  readonly id: string;
  readonly name: string;
}

/** What an attachment is. */
export type AttachmentType = 'image' | 'drawing' | 'audio';

/** A read-only view of a note. It doesn't update: read the note again for its current state. */
export interface Note {
  readonly id: string;
  readonly title: string;
  /** The body as sanitized HTML. Empty for checklists. */
  readonly content: string;
  /** The body as plain text. Empty for checklists. */
  readonly text: string;
  /** Lower-cased text that plain search looks at: title, body, items and label names. */
  readonly searchText: string;
  readonly isList: boolean;
  /** Checklist items in order. */
  readonly items: readonly NoteItem[];
  readonly labels: readonly NoteLabel[];
  readonly attachments: readonly AttachmentType[];
  /** Color id, for example `default`, `coral` or `mint`. */
  readonly color: string;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly trashed: boolean;
  readonly reminder: Reminder | null;
  /** Milliseconds since 1970. */
  readonly created: number;
  /** Milliseconds since 1970. */
  readonly edited: number;
}

/** Fields for a new note. All are optional. */
export interface NewNote {
  /**
   * A fixed id. Give imported notes an id derived from their source, so importing the
   * same thing twice, or on two devices, doesn't make copies.
   */
  id?: string;
  title?: string;
  /** HTML. Koop sanitizes it. */
  content?: string;
  isList?: boolean;
  items?: { text: string; checked?: boolean; indent?: number }[];
  /** Label ids, from {@link NotesApi.ensureLabel}. */
  labels?: string[];
  color?: string;
  pinned?: boolean;
  archived?: boolean;
  reminder?: Reminder | null;
  /** Milliseconds since 1970. Default: now. */
  created?: number;
  /** Milliseconds since 1970. Default: `created`. */
  edited?: number;
}

/** Changes to a note. Fields left out stay as they are. */
export interface NotePatch {
  title?: string;
  /** HTML. Koop sanitizes it. */
  content?: string;
  color?: string;
  pinned?: boolean;
  archived?: boolean;
  reminder?: Reminder | null;
}

/** Read and change notes. Changes are saved and synced like the user's own. */
export interface NotesApi {
  /** Every note, including archived and trashed ones. */
  list(): Note[];
  get(id: string): Note | undefined;
  /** Create a note and return its id. */
  create(note: NewNote): string;
  /** Change a note. Does nothing if it doesn't exist. */
  update(id: string, patch: NotePatch): void;
  /** The id of the label with this name, creating it if needed. Null if the name is blank. */
  ensureLabel(name: string): string | null;
  /** Group changes so the app updates once. */
  batch(fn: () => void): void;
  /** The first time a repeating reminder fires after `after`, or null if it doesn't. */
  nextOccurrence(reminder: Reminder, after: number): number | null;
}

// ---------------------------------------------------------------- extension points

/** An import command, shown in the main menu and in Settings → Data. */
export interface Importer {
  /** Unique within the plugin. */
  id: string;
  /** Menu text, for example "Import from Google Tasks". */
  title: string;
  /** Longer text for Settings. Default: `title`. */
  longTitle?: string;
  run(): void | Promise<void>;
}

/** Add import commands. */
export interface ImportersApi {
  register(importer: Importer): void;
}

/** Change how checklists behave. */
export interface ChecklistApi {
  /**
   * Let users nest items this deep (Koop's own limit is 1). Items that are already
   * deeper keep their depth. When several plugins set this, the largest value wins.
   */
  setMaxIndent(depth: number): void;
}

/** A search, ready to run against notes. */
export interface SearchQuery {
  /** Whether a note is a result. Called for every note, so keep it fast. */
  matches(note: Note): boolean;
  /** Lower-case text to highlight in the results. */
  highlight: string[];
}

/** Interprets what the user types in the search box. */
export interface SearchProvider {
  /** Called when the text changes, including while it is half typed. */
  parse(text: string): SearchQuery;
  /** Syntax examples shown in the empty search view. */
  help?: { example: string; description: string }[];
}

/** Replace how the search box is interpreted. */
export interface SearchApi {
  /** When several plugins set a provider, the first one is used. */
  setProvider(provider: SearchProvider): void;
}

/** What was on the clipboard. */
export interface PasteData {
  /** Empty when the clipboard has no HTML, for example after "paste as plain text". Not sanitized. */
  html: string;
  text: string;
}

/** Take part in editing a note's body. */
export interface EditorApi {
  /**
   * Handle a paste into the body of a text note. Return the text to insert, or null to
   * leave the paste to other plugins and Koop. Images are handled by Koop first.
   */
  onPaste(handler: (data: PasteData) => string | null): void;
}

/** Read this plugin's settings, as declared in its manifest. */
export interface SettingsApi {
  /** The current value, or the default. Always valid for the setting's definition. */
  get<T extends SettingValue>(key: string): T;
  /** Called after any of this plugin's settings change, here or on another device. */
  onChange(fn: () => void): void;
}

/** Talk to the user. */
export interface UiApi {
  /** Show a short message at the bottom of the screen. */
  toast(text: string): void;
  /**
   * Let the user choose a file. Resolves to null if they cancel. Browsers only allow
   * this in direct response to a click, so call it before awaiting anything else.
   */
  pickFile(options?: { accept?: string }): Promise<File | null>;
}

/** Facts about the running app. */
export interface AppApi {
  readonly platform: Platform;
  /** The user's default reminder times, as `HH:MM`. */
  reminderTimes(): { morning: string; afternoon: string; evening: string };
}

/**
 * Everything a plugin can do. Whatever is registered through it is removed when the
 * plugin is disabled, so most plugins need no cleanup of their own.
 */
export interface PluginContext {
  readonly app: AppApi;
  readonly notes: NotesApi;
  readonly importers: ImportersApi;
  readonly checklist: ChecklistApi;
  readonly search: SearchApi;
  readonly editor: EditorApi;
  readonly settings: SettingsApi;
  readonly ui: UiApi;
  /** Run `fn` when the plugin is disabled, for things Koop doesn't know about, such as timers. */
  onDispose(fn: () => void): void;
}

/** A plugin's code. */
export interface Plugin {
  /** Called when the plugin is enabled, and at startup while it stays enabled. */
  activate(ctx: PluginContext): void | Promise<void>;
}

/** Declares a manifest. Returns it unchanged; it exists for type checking. */
export const defineManifest = (manifest: PluginManifest): PluginManifest => manifest;

/** Declares a plugin. Returns it unchanged; it exists for type checking. */
export const definePlugin = (plugin: Plugin): Plugin => plugin;
