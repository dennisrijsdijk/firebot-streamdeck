import streamDeck from "@elgato/streamdeck";
import { DataSourcePayload } from "./types/sdpi-components";

export async function timed<T>(operation: string, run: () => Promise<T>): Promise<T> {
    const start = performance.now();
    streamDeck.logger.debug(`${operation} started`);
    try {
        const result = await run();
        const count = Array.isArray(result) ? `, ${result.length} items` : "";
        streamDeck.logger.debug(`${operation} completed in ${(performance.now() - start).toFixed(1)} ms${count}`);
        return result;
    } catch (error) {
        streamDeck.logger.debug(`${operation} failed after ${(performance.now() - start).toFixed(1)} ms`);
        throw error;
    }
}

export async function sendOptions(payload: DataSourcePayload, endpoint?: string): Promise<void> {
    const action = streamDeck.ui.action;
    const context = action ? `${action.manifestId} (${action.id})` : "no active inspector";
    const operation = `Inspector ${payload.event} for ${context}${endpoint ? ` at ${endpoint}` : ""}`;
    streamDeck.logger.debug(`${operation} options (${payload.items.length}): ${JSON.stringify(payload.items)}`);
    await timed(operation, () => streamDeck.ui.sendToPropertyInspector(payload));
}
