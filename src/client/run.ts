import { useMutation, useQuery } from "@tanstack/react-query";
import { Mutex } from "async-mutex";
import { client } from "client/trpc";
import { store } from "store";
import { atom, useAtom, useAtomValue, useSetAtom } from "jotai";
import {
  identity,
  isArray,
  isNumber,
  omit,
  pick,
  range,
  slice,
  throttle,
  trim,
} from "lodash";
import { useRef } from "react";
import { Output, type Stats, type TickAgent } from "smart";
import { id } from "utils";
import {
  appendAtom,
  clearAtom,
  logAtom,
  State,
  statsAtom,
  timeAtom,
} from "./state";

// ─── Input State ─────────────────────────────────────────────────────────────

export const mapFileAtom = atom<File | null>(null);
export const scenarioFileAtom = atom<File | null>(null);
export const solutionFileAtom = atom<File | null>(null);

/** Trajectory JSON file — treated as mock Vicon data, sent to server for replay. */
export const jsonFileAtom = atom<File | null>(null);
export const useJsonFile = () => useAtom(jsonFileAtom);

/** Number of robots in the current JSON / Vicon replay (set when first tick arrives). */
export const jsonAgentCountAtom = atom<number>(0);
export const useJsonAgentCount = () => useAtom(jsonAgentCountAtom);

/** First-frame agent poses — used for initial placement before streaming starts. */
export const jsonInitialAgentsAtom = atom<TickAgent[]>([]);
export const useJsonInitialAgents = () => useAtomValue(jsonInitialAgentsAtom);

export const useMapFile = () => useAtom(mapFileAtom);
export const useScenarioFile = () => useAtom(scenarioFileAtom);
export const useSolutionFile = () => useAtom(solutionFileAtom);

export const flipAtom = atom<boolean>(false);
export const useFlip = () => useAtom(flipAtom);

export const maxSpeedAtom = atom<number>(4);
export const useMaxSpeed = () => useAtom(maxSpeedAtom);

export const accelerationAtom = atom<number>(1);
export const useAcceleration = () => useAtom(accelerationAtom);

export const angularMaxSpeedAtom = atom<number>(1);
export const useAngularMaxSpeed = () => useAtom(angularMaxSpeedAtom);

export const angularAccelerationAtom = atom<number>(3.0);
export const useAngularAcceleration = () => useAtom(angularAccelerationAtom);

// ─── Computed ────────────────────────────────────────────────────────────────

export function useSolutionContents() {
  const [file] = useSolutionFile();
  const [flip] = useFlip();
  return useQuery({
    queryKey: ["solution", id(file), flip],
    queryFn: async () => {
      if (!file) return null;
      const text = await file.text();
      const lines = trim(text).split("\n");
      return {
        text,
        count: lines.length,
        paths: lines.map((l) => {
          const [, p] = l.split(":");
          const pairs = p.split("->");
          return pairs.filter(identity).map((p) => {
            const [x, y] = trim(p, "()").split(",");
            return flip ? { x: +x, y: +y } : { x: +y, y: +x };
          });
        }),
      };
    },
  });
}

// ─── Run ─────────────────────────────────────────────────────────────────────

export const bufferingAtom = atom<boolean>(false);
export const useBuffering = () => useAtomValue(bufferingAtom);

export const initialisedAtom = atom<boolean>(true);
export const useInitialised = () => useAtomValue(initialisedAtom);

const mutex = new Mutex();

/** tRPC wraps payloads as either { data, id } or a legacy tuple — normalise here. */
function unwrapSubscriptionData(
  a: { data: Output[]; id: string } | [string, Output[], null]
): Output[] {
  return isArray(a) ? a[1] : a.data;
}

/**
 * Shared handler for messages streamed from smart-service (both `run` and `runVicon`).
 * Each server batch may contain ticks, progress updates, errors, etc.
 */
function handleStreamBatch(
  data: Output[],
  ctx: {
    agentState: State["agentState"];
    progress: State["progress"];
    /** Mutable bag — adg_progress updates this in place. */
    bag: { adg: State["adg"] | undefined };
    actions: State[];
    simulationAgentCount?: number;
    onFirstTick?: (step: State["step"]) => void;
    firstTickDone?: { value: boolean };
    setInitialised: (v: boolean) => void;
    setLog: (fn: (t: string[]) => string[]) => void;
    setStats: (s: Omit<Stats, "type">) => void;
    reject: (err: unknown) => void;
  }
) {
  for (const d of data) {
    if (!("type" in d)) continue;

    switch (d.type) {
      case "state_change":
        if (isNumber(d.agent)) {
          ctx.agentState[d.agent] = d.value;
        } else if (ctx.simulationAgentCount) {
          range(ctx.simulationAgentCount).forEach((i) => {
            ctx.agentState[i] = d.value;
          });
        }
        ctx.setInitialised(true);
        break;

      case "message":
        ctx.setLog((t) => slice([...t, d.content], -100));
        break;

      case "adg_error":
        ctx.setLog((t) => [...t, `ADG Error: ${d.info}`]);
        break;

      case "adg_progress":
        ctx.bag.adg = d;
        break;

      case "tick":
        if (ctx.onFirstTick && ctx.firstTickDone && !ctx.firstTickDone.value) {
          ctx.onFirstTick(d);
          ctx.firstTickDone.value = true;
        }
        ctx.actions.push({
          step: d,
          adg: ctx.bag.adg,
          agentState: structuredClone(ctx.agentState),
          progress: structuredClone(ctx.progress),
        });
        ctx.setInitialised(true);
        break;

      case "exec_progress":
        ctx.progress[d.agent] = pick(d, "finished", "total");
        break;

      case "stats":
        ctx.setStats(omit(d, "type"));
        break;

      case "error":
        console.error(d.error);
        ctx.reject(d.error);
        break;
    }
  }
}

export function useRun() {
  const [mapFile] = useAtom(mapFileAtom);
  const [scenarioFile] = useAtom(scenarioFileAtom);
  const [solutionFile] = useAtom(solutionFileAtom);
  const [jsonFile] = useAtom(jsonFileAtom);
  const [flip] = useFlip();
  const [maxSpeed] = useAtom(maxSpeedAtom);
  const [acceleration] = useAtom(accelerationAtom);
  const [angularMaxSpeed] = useAtom(angularMaxSpeedAtom);
  const [angularAcceleration] = useAtom(angularAccelerationAtom);
  const { data: contents } = useSolutionContents();
  const append = useSetAtom(appendAtom);
  const clear = useSetAtom(clearAtom);
  const setStats = useSetAtom(statsAtom);
  const setLog = useSetAtom(logAtom);
  const abort = useRef<() => void | null>();
  const setBuffering = useSetAtom(bufferingAtom);
  const setInitialised = useSetAtom(initialisedAtom);

  return {
    abort,
    mutation: useMutation({
      mutationFn: () =>
        mutex.runExclusive(async () => {
          // ─── Mock Vicon path (JSON → server → stream back) ───────────────
          if (jsonFile) {
            setBuffering(true);
            setInitialised(false);
            // Must finish clearing before subscribing — otherwise async clear()
            // can reset agent count / cache after the first tick arrives.
            await clear();

            // Read the file in the browser, but do NOT parse it here anymore.
            // The whole string is sent to smart-service runVicon procedure.
            const trajectory = await jsonFile.text();
            const controller = new AbortController();

            let actions: State[] = [];
            // Append ticks to history; leading:true so the first frame shows immediately.
            const flush = throttle(
              () => {
                if (controller.signal.aborted) return;
                append(actions);
                actions = [];
              },
              50,
              { trailing: true, leading: true }
            );

            const agentState: State["agentState"] = {};
            const progress: State["progress"] = {};
            const bag = { adg: undefined as State["adg"] | undefined };
            let prev: State["step"] | undefined = undefined;
            const firstTickDone = { value: false };

            return await new Promise<void>((res, rej) => {
              abort.current = () => {
                controller.abort();
                s.unsubscribe();
                rej({ message: "Cancelled" });
              };

              const s = client.runVicon.subscribe(
                { trajectory, flipXY: flip, frameDelayMs: 100 },
                {
                  onData: (a) => {
                    const data = unwrapSubscriptionData(a);
                    handleStreamBatch(data, {
                      agentState,
                      progress,
                      bag,
                      actions,
                      setInitialised,
                      setLog,
                      setStats,
                      reject: rej,
                      firstTickDone,
                      onFirstTick: (step) => {
                        const agents = step.agents ?? [];
                        const counts = agents.map((a) => (a ? a.id + 1 : 0));
                        const count = counts.length ? Math.max(...counts) : 0;
                        store.set(jsonAgentCountAtom, count);
                        store.set(
                          jsonInitialAgentsAtom,
                          agents.filter(Boolean) as TickAgent[]
                        );
                      },
                    });
                    for (const d of data) {
                      if (d.type === "tick") {
                        flush();
                        prev = d;
                        // Advance the playhead as each frame arrives (Playback panel is optional).
                        store.set(timeAtom, d.clock);
                      }
                    }
                  },
                  signal: controller.signal,
                  onError: (error) => {
                    console.error(error);
                    s.unsubscribe();
                    rej(error);
                  },
                  onComplete: () => {
                    flush.flush();
                    if (prev) {
                      actions.push({
                        step: prev,
                        adg: bag.adg,
                        agentState: structuredClone(agentState),
                        progress: structuredClone(progress),
                      });
                      append(actions);
                    }
                    s.unsubscribe();
                    res();
                  },
                }
              );
            });
          }

          // ─── Argos simulation path (unchanged) ───────────────────────────
          if (!mapFile || !scenarioFile || !solutionFile || !contents?.count)
            return;
          setBuffering(true);
          setInitialised(false);
          await clear();
          const controller = new AbortController();

          const options = {
            agents: contents.count,
            map: await mapFile.text(),
            scen: await scenarioFile.text(),
            paths: await solutionFile.text(),
            flipXY: flip,
            acceleration,
            maxSpeed,
            angularMaxSpeed,
            angularAcceleration,
          };

          let actions: State[] = [];
          const f = throttle(
            () => {
              if (controller.signal.aborted) return;
              append(actions);
              actions = [];
            },
            1500,
            { trailing: true, leading: false }
          );

          const agentState: State["agentState"] = {};
          const progress: State["progress"] = {};
          const bag = { adg: undefined as State["adg"] | undefined };
          let prev: State["step"] | undefined = undefined;

          return await new Promise<void>((res, rej) => {
            abort.current = () => {
              controller.abort();
              s.unsubscribe();
              rej({ message: "Cancelled" });
            };

            const s = client.run.subscribe(options, {
              onData: (a) => {
                const data = unwrapSubscriptionData(a);
                handleStreamBatch(data, {
                  agentState,
                  progress,
                  bag,
                  actions,
                  simulationAgentCount: contents.count,
                  setInitialised,
                  setLog,
                  setStats,
                  reject: rej,
                });
                for (const d of data) {
                  if (d.type === "tick") {
                    f();
                    prev = d;
                  }
                }
              },
              signal: controller.signal,
              onError: (error) => {
                console.error(error);
                s.unsubscribe();
                rej(error);
              },
              onComplete: () => {
                if (prev) {
                  actions.push({
                    step: prev,
                    adg: bag.adg,
                    agentState: structuredClone(agentState),
                    progress: structuredClone(progress),
                  });
                }
                s.unsubscribe();
                res();
              },
            });
          });
        }),
      onSettled: () => {
        setBuffering(false);
        setInitialised(true);
      },
      mutationKey: [
        "run",
        contents?.count,
        id(mapFile),
        id(scenarioFile),
        id(solutionFile),
        id(jsonFile),
      ],
    }),
  };
}
