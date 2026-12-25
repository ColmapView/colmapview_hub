export type PreparedCatalogRow = { id: string; json: string };
export function synchronizeCatalog(database: D1Database, generation: string, rows: PreparedCatalogRow[]): Promise<{ written: number; unchanged: number }>;
export function protectCatalog(database: D1Database, live: string, target: string): Promise<void>;
export function cleanupCatalog(database: D1Database, generation: string): Promise<void>;
