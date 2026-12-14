type Listener = (...args: never[]) => void;

/**
 * A minimal typed event emitter: the call layer announces what happened, the page listens.
 * A failing listener is logged and never stops the others.
 */
export class Emitter<Events extends { [K in keyof Events]: Listener }> {
    private readonly listeners: { [E in keyof Events]?: Events[E][] } = {};

    on<E extends keyof Events>(event: E, listener: Events[E]): void {
        (this.listeners[event] ??= []).push(listener);
    }

    protected emit<E extends keyof Events>(event: E, ...args: Parameters<Events[E]>): void {
        for (const listener of this.listeners[event] ?? []) {
            try {
                (listener as (...a: Parameters<Events[E]>) => void)(...args);
            } catch (e) {
                console.error(`listener of ${String(event)} failed:`, e);
            }
        }
    }
}
