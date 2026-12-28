// Global index persistence is intentionally disabled.
// Catalog indexes are built from CinemaBox API responses and cached only in
// the current runtime. This module remains as a small compatibility surface
// for the catalog-index implementation.
export async function globalBuilt() { return null; }
export async function writeGlobal() { return false; }
export async function readGlobal() { return null; }
