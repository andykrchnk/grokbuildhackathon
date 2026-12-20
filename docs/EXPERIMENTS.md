# Experiment log

The rover has ten simulated seconds to travel at least 5 m, climb a 15° incline and reach a raised platform without tipping. The evaluator translates “without tipping” into a maximum sampled tilt of 30°. It requires at least 0.3 m beyond the platform edge with final platform contact.

## Grok-generated rover

| Check                | Threshold | Measured |
| -------------------- | --------: | -------: |
| Forward displacement |     ≥ 5 m |  8.534 m |
| Peak tilt            |     ≤ 30° |  15.003° |
| Platform travel      |   ≥ 0.3 m |  4.834 m |

The first scored iteration passed. The four motors used −9 rad/s targets and 6 N·m limits. Recompiling the saved design and running 1,200 steps at 120 Hz reproduced all nine reported metric values locally. This is one design on one course. It does not estimate the success rate of new prompts.

[Generated CAD](evidence/design.ts.txt) · [Assembly](evidence/assembly.json) · [Frozen test](evidence/input.json) · [All measurements](evidence/evaluation.json) · [Rebuild instructions](DEMO.md)

![Eight chronological poses of the live rover run rendered for visual review](evidence/review.png)

The browser renders eight poses for review. The [evaluator](../packages/evaluation/src/index.ts) uses simulation data, including the initial pose and all 1,200 output steps.

## Reference rover

The [scripted comparison](../apps/server/src/seed-vehicle.ts) changes wheel speed while holding geometry, course and the 2 N·m torque limit fixed within each pair. The first run misses distance and platform travel. The faster rover satisfies all three checks.

| Course                                   | Motor target | Forward | Peak tilt | Platform travel | Verdict |
| ---------------------------------------- | -----------: | ------: | --------: | --------------: | ------- |
| Current seed, 2.0 m horizontal ramp run  |     −2 rad/s | 1.765 m |   15.003° |             0 m | Failed  |
| Current seed, 2.0 m horizontal ramp run  |    −10 rad/s | 9.664 m |   15.003° |         6.664 m | Passed  |
| Recorded demo, 2.5 m horizontal ramp run |     −2 rad/s | 1.765 m |   15.003° |             0 m | Failed  |
| Recorded demo, 2.5 m horizontal ramp run |    −10 rad/s | 9.618 m |   15.003° |         6.118 m | Passed  |

| Recorded iteration 01                                           | Recorded iteration 02                                                   |
| --------------------------------------------------------------- | ----------------------------------------------------------------------- |
| ![Rover still on the incline at ten seconds](evidence/ramp.jpg) | ![Rover on the elevated platform at ten seconds](evidence/platform.jpg) |

The current seed starts the platform at X = 3 m. The footage starts it at 3.5 m. The live Grok course starts it at 3.7 m. Compare revisions within one course. [Course generation and contact checks](../packages/harness/src/requirements.ts) explain how the platform score is calculated.

## Other mechanisms and regression checks

The [harness tests](../packages/harness/src/harness.test.ts) exercise three different mechanisms with the Docker CAD worker and Rapier. After [setup](DEMO.md), run

```sh
CAD_INTEGRATION=1 node --experimental-strip-types --test --test-name-pattern='rover must climb|loaded four-bar|Rapier swings' packages/harness/src/harness.test.ts
```

- **Rover** checks ramp contact and the final platform result at 60, 120 and 240 Hz.
- **[Pendulum](../examples/pendulum/)** checks a swinging body, stationary support and independent reset.
- **[Four-bar wiper](../examples/wiper/)** checks at least three cycles and a 70° sweep over 4.8 seconds at 60 and 120 Hz. A deliberately frozen rocker must register zero cycles.

These tests passed locally. The wiper values above are acceptance thresholds, not a claim about a new Grok generation.
