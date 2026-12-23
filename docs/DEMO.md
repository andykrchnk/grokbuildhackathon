# From a rover prompt to a measured result

Run the commands below from the repository root with Node 24, pnpm 9.0.2, Bun and Docker. Only the live design section needs a model account.

```sh
pnpm install --frozen-lockfile
pnpm cad:setup
```

## Rebuild the recorded Grok design

Grok generated a [chassis and a reusable wheel](evidence/design.ts.txt). The [assembly](evidence/assembly.json) places four instances on motorized revolute joints. The [experiment input](evidence/input.json) includes the actual terrain, criteria and sampling settings. These files are enough to rebuild and score the mechanism without a browser or database.

```sh
work="$(mktemp -d)/rover"
bun apps/cli/src/main.ts init --workspace "$work" --input docs/evidence/input.json --json
cp docs/evidence/design.ts.txt "$work/workspace/design.ts"
cp docs/evidence/assembly.json "$work/workspace/assembly.json"
node -p "JSON.stringify(require('./docs/evidence/input.json').task.simulation)" > "$work/config.json"
bun apps/cli/src/main.ts iterate --workspace "$work" --input "$work/config.json" --json
```

Look for `evaluation.passed` and compare the measurements with [the saved evaluation](evidence/evaluation.json). Expect about **8.602 m** forward, **15.013°** peak tilt and **4.902 m** on the platform. The recorded run measured 8.534 m, 15.003° and 4.834 m. The simulation has changed a little since then, and the design still passes. Each run creates new IDs. Inspect `$work/iterations/<id>/` for the source, compiled assembly, simulation frames and evaluation. The CLI sends design code to the Docker runner. Never import it into the host process.

## See a failure and a correction

```sh
export EXPERIMENTS_ROOT="$PWD/experiments"
bun apps/server/src/seed-vehicle.ts --ramp
```

1. The [seed](../apps/server/src/seed-vehicle.ts) combines [reference CAD](../examples/ramp-rover/design.ts) with the [vehicle assembly](../examples/vehicle/assembly.json). It sets all four motor targets to −2 rad/s.
2. The rover stays upright but misses both distance and platform checks. The harness saves the failure.
3. The seed supplies −10 rad/s on the next edit. Torque stays limited to 2 N·m per motor. The same test now passes.
4. Follow [View the replay](../README.md#view-the-replay) with the same experiment root. Open the printed path, select iteration 01 and scrub to 10 seconds. Switch to iteration 02 and compare the three measured values.

The seed scripts the edit so anyone can reproduce the comparison. The simulator and evaluator run normally. To exercise automatic feedback with a controlled provider, run `bun test apps/server/src/sessions.test.ts -t 'independent planning freezes'`.

## Live design

[Enable Grok Build](GROK.md), create a new project and submit the original prompt.

> Design a four-wheel electric rover that travels 5 metres within 10 seconds, climbs a 15-degree ramp and reaches the elevated platform without tipping over.

Watch the test targets and terrain appear. Treat the sketch as provisional. Once a scored iteration appears, inspect its trajectory and compare the measurements with the targets. If a check fails and attempts remain, watch for the next design edit. The agent chooses the geometry and changes in this mode. A fresh request may pass immediately, produce a different course or exhaust its budget.

The [experiment log](EXPERIMENTS.md) separates the recorded live result from both reference courses.
