export function slug(key: string): string {
  const clean = key.replace(/[^a-zA-Z0-9._-]/g, "_");
  if (clean.length > 40) {
    let hash = 0;
    for (let i = 0; i < key.length; i++) {
      hash = (hash << 5) - hash + key.charCodeAt(i);
      hash |= 0;
    }
    const hashStr = Math.abs(hash).toString(36);
    return `${clean.slice(0, 30)}_${hashStr}`;
  }
  return clean;
}
