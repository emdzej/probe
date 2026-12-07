/**
 * Favourite tiles (Diagnose script menus, Code chassis), kept in localStorage per list. Favourites sort first and are
 * never filtered out by the search box.
 */
const PREFIX = "probe.web.favourites.";

function load(list: string): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(PREFIX + list) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export class Favourites {
  #list: string;
  ids = $state<string[]>([]);

  constructor(list: string) {
    this.#list = list;
    this.ids = load(list);
  }

  has(id: string): boolean {
    return this.ids.includes(id);
  }

  toggle(id: string): void {
    this.ids = this.has(id) ? this.ids.filter((x) => x !== id) : [...this.ids, id];
    try {
      localStorage.setItem(PREFIX + this.#list, JSON.stringify(this.ids));
    } catch {
      /* storage full or blocked: favourites just won't persist */
    }
  }

  /** Favourites first (in list order), then the rest that pass `matches`. */
  arrange<T>(items: T[], id: (item: T) => string, matches: (item: T) => boolean): T[] {
    const fav = items.filter((i) => this.has(id(i)));
    return [...fav, ...items.filter((i) => !this.has(id(i)) && matches(i))];
  }
}
