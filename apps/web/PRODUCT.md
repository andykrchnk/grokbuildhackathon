# Product

<!-- impeccable:product-schema 1 -->

## Platform

Web

## Users

Mechanical engineers and hardware teams exploring a mechanism before building a physical prototype. They need to see what the agent changed, how the mechanism moved and which requirements it met.

## Product Purpose

TendonAI lets engineers build hardware like software. Describe a goal, freeze measurable checks, run the design and inspect failures before the next revision.

## Positioning

Grok Build edits CAD geometry and assembly data. The engineering harness evaluates recorded motion independently. The [rover experiment](../../docs/EXPERIMENTS.md) demonstrates why a convincing shape alone is insufficient.

## Operating Context

A project opens into a 3D workspace. A new project starts empty. Use the assembly tree to inspect parts, the stress test to load one of them, the chat to direct changes and the timeline to compare saved runs. Keep the current model visible during edits.

## Capabilities and Constraints

- A live sketch shows approximate geometry. A validated CAD preview and a scored simulation have different meanings.
- Stream agent activity through the local Bun server. Preserve the distinction between an invalid design, a failed check and an unverified requirement.
- Motion tests use rigid bodies. A passing motion test says nothing about structural strength or manufacturing readiness.
- The stress test estimates how much load one part takes on its own. It leaves out screws, glue, welds, impact, heat, vibration, wear and how a print is filled. Call its result an estimate, show its doubts and never use it as proof that a part is safe.

## Brand Commitments

Use TendonAI consistently. Give the mechanism the most room on screen. Avoid decorative AI imagery and keep status changes readable without moving controls.

## Evidence on Hand

Use [recorded inputs and outputs](../../docs/evidence/) and the [demo walkthrough](../../docs/DEMO.md). Label scripted comparisons. Do not invent benchmarks or customer claims.

## Product Principles

- Make the path from prompt to measured result visible.
- Keep test thresholds beside the observed values.
- Preserve the link between an iteration and its replay.
