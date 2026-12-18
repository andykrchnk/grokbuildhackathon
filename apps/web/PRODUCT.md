# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary audience for now: hackathon judges watching a live demo. They see the product for a few minutes, on a projector or a laptop, and must understand the agent loop at a glance. Secondary (future): mechanical and hardware engineers who iterate on parts.

## Product Purpose

TendonAI is an engineering workspace where a design agent (Grok Build) edits a mechanical assembly, runs a headless physics simulation, and reports each design iteration against frozen objectives. Success: a viewer sees a prompt turn into a new, simulated iteration they can open in the 3D viewport.

## Positioning

The agent does not just chat about CAD: it changes the assembly, simulates it, and links every result back to a concrete iteration, camera focus and recording.

## Operating Context

Single-screen workspace: assembly tree (parts, visibility, selection), 3D viewport (grid, focus, reset), simulation timeline (play, seek, speed, iteration), and the design agent chat (streamed replies, tool steps, result cards, stop, queue).

## Capabilities and Constraints

- Demo assembly: spur gear reducer (pinion, driven gear, shafts, base plate, bearing seats, bolts) with three iterations.
- Agent events stream over SSE from the local Bun server; tool calls, results and iteration events are real when the server runs.
- Stack: React 19, TanStack Start/Router, Tailwind 4, Base UI ("Fluid" component registry), react-three-fiber, Zustand.

## Brand Commitments

- The product name is "TendonAI" (renamed from Axial). Logo, typeface and palette may change.
- No generic "AI" visual cues (sparkles, gradient orbs, glowing chat bubbles).

## Evidence on Hand

Demo data in `src/entities/assembly` and `src/entities/simulation`. No customer, benchmark or performance claims exist; none may be invented.

## Product Principles

- Show the loop: prompt → work → iteration → viewport.
- The model and its simulation are the hero; chrome recedes.
- Every agent result is traceable to an iteration.
