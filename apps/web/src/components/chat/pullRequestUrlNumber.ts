const TRAILING_NUMBER = /\/(\d{1,12})\/?$/;

/** The number that ends the URL path, such as `1842` in `/pull/1842`. Null when the path has none. */
export function pullRequestNumberFromUrl(url: string): string | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  return TRAILING_NUMBER.exec(path)?.[1] ?? null;
}
