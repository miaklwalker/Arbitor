import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "./schema.ts";

export type Db = ReturnType<typeof drizzle<typeof schema>>;

let instance: Db | undefined;

/** Opens (creating and migrating) the one local database file. */
export function openDb(file: string, migrationsFolder: string): Db {
    mkdirSync(path.dirname(file), { recursive: true });
    const sqlite = new Database(file);
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("foreign_keys = ON");
    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder });
    instance = db;
    return db;
}

export function db(): Db {
    if (!instance) throw new Error("Database not opened yet.");
    return instance;
}
