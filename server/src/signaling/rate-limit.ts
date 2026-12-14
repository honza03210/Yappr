/**
 * Small in-memory rate limiting primitives for the signaling server.
 */

/**
 * Token bucket - allows bursts up to `capacity`, refilled at `refillPerSecond`.
 */
export class TokenBucket {
    private tokens: number;
    private lastRefill: number;

    constructor(private readonly capacity: number, private readonly refillPerSecond: number) {
        this.tokens = capacity;
        this.lastRefill = Date.now();
    }

    tryTake(cost = 1): boolean {
        const now = Date.now();
        this.tokens = Math.min(this.capacity, this.tokens + (now - this.lastRefill) / 1000 * this.refillPerSecond);
        this.lastRefill = now;
        if (this.tokens < cost) return false;
        this.tokens -= cost;
        return true;
    }

    get isFull(): boolean {
        return this.tokens >= this.capacity;
    }
}

/**
 * One token bucket per key (e.g. per IP address). Idle, full buckets are periodically dropped.
 */
export class KeyedRateLimiter {
    private buckets = new Map<string, TokenBucket>();

    constructor(private readonly capacity: number, private readonly refillPerSecond: number) {
        setInterval(() => {
            for (const [key, bucket] of this.buckets) {
                // forces a refill computation, then drops buckets nobody is using
                if (bucket.tryTake(0) && bucket.isFull) this.buckets.delete(key);
            }
        }, 60_000).unref();
    }

    tryTake(key: string, cost = 1): boolean {
        let bucket = this.buckets.get(key);
        if (!bucket) {
            bucket = new TokenBucket(this.capacity, this.refillPerSecond);
            this.buckets.set(key, bucket);
        }
        return bucket.tryTake(cost);
    }
}

/**
 * Limits how many async tasks (argon2 hashes) run at once and how many may wait.
 * Protects the CPU no matter how many sockets/IPs an attacker uses.
 */
export class ConcurrencyLimiter {
    private running = 0;
    private waiting: (() => void)[] = [];

    constructor(private readonly maxConcurrent: number, private readonly maxQueued: number) {
    }

    /**
     * Runs the task, or returns null without running it if the queue is full.
     */
    async run<T>(task: () => Promise<T>): Promise<T | null> {
        if (this.running >= this.maxConcurrent) {
            if (this.waiting.length >= this.maxQueued) return null;
            // the finishing task hands its slot over directly, `running` stays unchanged
            await new Promise<void>(resolve => this.waiting.push(resolve));
        } else {
            this.running++;
        }
        try {
            return await task();
        } finally {
            const next = this.waiting.shift();
            if (next) next();
            else this.running--;
        }
    }
}
