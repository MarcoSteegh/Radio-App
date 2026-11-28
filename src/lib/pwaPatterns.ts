// OpenStreetMap serves tiles from the canonical host and the a/b/c shards.
// The runtime cache must cover all of them; otherwise most map tiles are never
// cached. Keep the pattern anchored on the host so lookalike domains don't match.
export const OSM_TILE_URL_PATTERN = /^https:\/\/(?:[a-c]\.)?tile\.openstreetmap\.org\//i
