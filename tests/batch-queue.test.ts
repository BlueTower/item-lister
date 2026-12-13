import { expect, it } from "vitest";
import { createAsyncQueue, runBatch } from "@/lib/batch-queue";
it.each([10, 25, 100])(
  "processes %i unique items within concurrency and keeps going after an error",
  async (count) => {
    let active = 0,
      maximum = 0;
    const seen: number[] = [];
    const result = await runBatch(
      Array.from({ length: count }, (_, i) => i),
      3,
      async (i) => {
        active++;
        maximum = Math.max(maximum, active);
        await new Promise((r) => setTimeout(r, 1));
        seen.push(i);
        active--;
        if (i === 5) throw new Error("Simulated item failure");
      },
    );
    expect(seen).toHaveLength(count);
    expect(new Set(seen).size).toBe(count);
    expect(maximum).toBe(3);
    expect(result.errors).toHaveLength(1);
  },
);
it("pause stops new work while active items finish", async () => {
  let paused = false;
  const seen: number[] = [];
  const result = await runBatch(
    [1, 2, 3, 4, 5],
    2,
    async (i) => {
      await Promise.resolve();
      seen.push(i);
      paused = true;
    },
    { paused: () => paused },
  );
  expect(seen).toEqual([1, 2]);
  expect(result.completed).toBe(2);
});

it("createAsyncQueue bounds dynamic submissions to concurrency, preserves FIFO order, and survives errors", async () => {
  let active = 0;
  let maxActive = 0;
  const started: number[] = [];
  const finished: number[] = [];
  const states: { active: number; pending: number }[] = [];
  const resolvers = new Map<number, () => void>();
  let allDone!: () => void;
  const donePromise = new Promise<void>((r) => {
    allDone = r;
  });

  const q = createAsyncQueue<number>(
    2,
    async (id) => {
      started.push(id);
      if (id === 3) throw new Error("sync-like failure");
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((r) => resolvers.set(id, r));
      active--;
      finished.push(id);
      if (id === 2) throw new Error("async failure");
    },
    {
      onChange: (state) => {
        states.push(state);
        if (state.active === 0 && state.pending === 0 && started.length === 6) {
          allDone();
        }
      },
    },
  );

  for (const id of [1, 2, 3, 4]) q.enqueue(id);
  expect(started).toEqual([1, 2]);
  expect(q.active).toBe(2);
  expect(q.pending).toBe(2);

  // Enqueue more items while earlier ones are still active.
  q.enqueue(5);
  q.enqueue(6);
  expect(q.pending).toBe(4);
  expect(maxActive).toBe(2);

  // Finish active items one by one and confirm slots refill strictly in FIFO order.
  resolvers.get(1)!();
  await new Promise((r) => setTimeout(r, 5));
  // Item 3 failed immediately and released its slot to item 4.
  expect(started).toEqual([1, 2, 3, 4]);
  expect(maxActive).toBe(2);

  resolvers.get(2)!();
  await new Promise((r) => setTimeout(r, 5));
  expect(started).toEqual([1, 2, 3, 4, 5]);

  resolvers.get(4)!();
  await new Promise((r) => setTimeout(r, 5));
  expect(started).toEqual([1, 2, 3, 4, 5, 6]);

  resolvers.get(5)!();
  resolvers.get(6)!();
  await donePromise;

  expect(maxActive).toBe(2);
  expect(finished).toEqual([1, 2, 4, 5, 6]);
  expect(q.active).toBe(0);
  expect(q.pending).toBe(0);
  expect(states[states.length - 1]).toEqual({ active: 0, pending: 0 });
});

it("createAsyncQueue clear drops queued items without interrupting active ones", async () => {
  const started: number[] = [];
  const resolvers: (() => void)[] = [];
  const q = createAsyncQueue<number>(2, async (id) => {
    started.push(id);
    await new Promise<void>((r) => resolvers.push(r));
  });

  for (const id of [1, 2, 3, 4, 5]) q.enqueue(id);
  expect(started).toEqual([1, 2]);
  expect(q.pending).toBe(3);

  q.clear();
  expect(q.pending).toBe(0);
  expect(q.active).toBe(2);

  resolvers.forEach((r) => r());
  await new Promise((r) => setTimeout(r, 5));
  expect(started).toEqual([1, 2]);
  expect(q.active).toBe(0);
  expect(q.pending).toBe(0);
});

it("createAsyncQueue rejects invalid concurrency", () => {
  expect(() => createAsyncQueue(0, async () => {})).toThrow("Invalid concurrency");
  expect(() => createAsyncQueue(-1, async () => {})).toThrow("Invalid concurrency");
  expect(() => createAsyncQueue(1.5, async () => {})).toThrow("Invalid concurrency");
});
