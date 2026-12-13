export interface QueueProgress {
  completed: number;
  total: number;
  elapsedMs: number;
}
export interface AsyncQueueState {
  active: number;
  pending: number;
}
export interface AsyncQueue<T> {
  enqueue: (item: T) => void;
  clear: () => void;
  readonly active: number;
  readonly pending: number;
}
/**
 * Dynamic FIFO background queue with bounded concurrency.
 * New items can be enqueued at any time; at most `concurrency` workers run
 * simultaneously, and a failing item never stalls subsequent work.
 */
export function createAsyncQueue<T>(
  concurrency: number,
  worker: (item: T) => Promise<void>,
  options: {
    onChange?: (state: AsyncQueueState) => void;
  } = {},
): AsyncQueue<T> {
  if (!Number.isInteger(concurrency) || concurrency < 1)
    throw new Error("Invalid concurrency");
  const queue: T[] = [];
  let active = 0;
  const notify = () =>
    options.onChange?.({ active, pending: queue.length });
  const drain = () => {
    while (active < concurrency && queue.length > 0) {
      const item = queue.shift()!;
      active++;
      let run: Promise<void>;
      try {
        run = Promise.resolve(worker(item));
      } catch (err) {
        run = Promise.reject(err);
      }
      run
        .catch(() => {})
        .finally(() => {
          active--;
          drain();
          notify();
        });
    }
  };
  return {
    enqueue(item: T) {
      queue.push(item);
      drain();
      notify();
    },
    clear() {
      if (queue.length === 0) return;
      queue.length = 0;
      notify();
    },
    get active() {
      return active;
    },
    get pending() {
      return queue.length;
    },
  };
}
/** Bounded workers stop claiming new items on pause; in-flight work finishes. */
export async function runBatch<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
  options: {
    paused?: () => boolean;
    progress?: (progress: QueueProgress) => void;
  } = {},
) {
  if (!Number.isInteger(concurrency) || concurrency < 1)
    throw new Error("Invalid concurrency");
  let cursor = 0,
    completed = 0;
  const start = Date.now();
  const errors: unknown[] = [];
  const report = () =>
    options.progress?.({
      completed,
      total: items.length,
      elapsedMs: Date.now() - start,
    });
  report();
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (cursor < items.length && !options.paused?.()) {
        const item = items[cursor++];
        try {
          await worker(item);
        } catch (e) {
          errors.push(e);
        }
        completed++;
        report();
      }
    }),
  );
  return { completed, total: items.length, errors };
}
