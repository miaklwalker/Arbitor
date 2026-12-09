import Database from "better-sqlite3";

/**
 * Gives a preview of Arbiter itself a copy of your data, so it opens looking like
 * your app rather than onboarding. Runs that were open are closed in the copy, so
 * the preview never resumes an agent or touches a real run.
 */
export async function seedArbiterData(source: { backup(destination: string): Promise<unknown> }, destination: string): Promise<void> {
    await source.backup(destination);
    const copy = new Database(destination);
    try {
        copy.prepare("update features set status = 'abandoned' where status in ('running', 'waiting', 'paused')").run();
        copy.prepare("delete from settings where key = 'quotaPause'").run();
    } finally {
        copy.close();
    }
}
