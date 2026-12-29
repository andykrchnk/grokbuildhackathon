---
name: TendonAI
description: Canvas-first engineering workspace where a design agent edits, simulates and reports on a mechanical assembly.
colors:
    accent-light: '#2f6fed'
    accent-dark: '#4d8dff'
    stage-light: '#eceef1'
    stage-dark: '#0b0c0e'
    background-light: '#f7f7f8'
    background-dark: '#0f1012'
    surface-3-light: '#ffffff'
    surface-3-dark: '#1c1d21'
    surface-2-dark: '#17181b'
    foreground-light: '#18191b'
    foreground-dark: '#ecedef'
    muted-light: '#5f636b'
    muted-dark: '#969aa3'
    border-light: '#e4e5e8'
    border-dark: '#232429'
    neutral-fill-light: '#eceef1'
    neutral-fill-dark: '#24262b'
    status-done: '#22c55e'
    status-needs-you: '#f59e0b'
    status-failed: '#ef4444'
    destructive-light: '#d4343a'
    destructive-dark: '#f2555a'
typography:
    display:
        fontFamily: 'Mona Sans, ui-sans-serif, system-ui, sans-serif'
        fontSize: '28px'
        fontWeight: 600
        lineHeight: '34px'
        letterSpacing: '-0.005em'
    title:
        fontFamily: 'Mona Sans, ui-sans-serif, system-ui, sans-serif'
        fontSize: '16px'
        fontWeight: 600
        lineHeight: '22px'
    subtitle:
        fontFamily: 'Mona Sans, ui-sans-serif, system-ui, sans-serif'
        fontSize: '14px'
        fontVariation: "'wght' 550, 'opsz' 18"
        lineHeight: '20px'
    body:
        fontFamily: 'Mona Sans, ui-sans-serif, system-ui, sans-serif'
        fontSize: '13px'
        fontVariation: "'wght' 400, 'opsz' 14"
        lineHeight: '20px'
    label:
        fontFamily: 'Mona Sans, ui-sans-serif, system-ui, sans-serif'
        fontSize: '13px'
        fontVariation: "'wght' 550, 'opsz' 18"
        lineHeight: '20px'
    caption:
        fontFamily: 'Mona Sans, ui-sans-serif, system-ui, sans-serif'
        fontSize: '12px'
        lineHeight: '16px'
    micro:
        fontFamily: 'Mona Sans, ui-sans-serif, system-ui, sans-serif'
        fontSize: '11px'
        lineHeight: '14px'
    measure:
        fontFamily: 'JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, monospace'
        fontSize: '12px'
        lineHeight: '16px'
        fontFeature: 'tnum'
rounded:
    item: '8px'
    container: '12px'
    dock: '16px'
    full: '9999px'
spacing:
    inset: '4px'
    card-inset: '6px'
    gap: '8px'
    edge: '12px'
    control-compact: '28px'
    control: '32px'
    chrome-height: '40px'
components:
    chrome-pill:
        backgroundColor: '{colors.surface-3-dark}'
        rounded: '{rounded.container}'
        padding: '4px'
        height: '40px'
    floating-window:
        backgroundColor: '{colors.surface-3-dark}'
        rounded: '{rounded.container}'
        width: '272px'
    agent-dock:
        backgroundColor: '{colors.surface-3-dark}'
        rounded: '{rounded.dock}'
        padding: '4px'
        width: '520px'
    button-primary:
        backgroundColor: '{colors.foreground-dark}'
        textColor: '{colors.background-dark}'
        rounded: '{rounded.item}'
        height: '36px'
    button-ghost:
        textColor: '{colors.muted-dark}'
        rounded: '{rounded.item}'
        size: '32px'
    status-badge:
        backgroundColor: '{colors.neutral-fill-dark}'
        textColor: '{colors.foreground-dark}'
        typography: '{typography.caption}'
        rounded: '{rounded.full}'
        height: '20px'
    tree-row-selected:
        textColor: '{colors.foreground-dark}'
        rounded: '{rounded.item}'
        height: '28px'
---

# Design System: TendonAI

The displayed product name is always read from `env.VITE_APP_NAME` (`src/shared/config/env.ts:3`, default "TendonAI"); never hard-code it. The system is Fluid Functionalism (Base UI flavor): components in `src/shared/ui`, motion and type in `src/shared/lib`, stock tokens in `src/shared/fluid.css`, TendonAI overrides in `src/shared/theme.css`. Tokens above list the dark value where only one fits a component slot; light values are in the color list.

## Overview

**Creative North Star: "The Model Owns the Screen"**

The 3D assembly fills the viewport edge to edge on a flat stage, and every tool floats over it as a small glass surface: project pill top-left, tool pill top-center, Assembly window or stress test top-right, simulation card bottom-left, the agent's dock bottom-center, moving to the left side while the conversation is open. Chrome is compact, quiet and precise, in the register of a pro instrument rather than a chat app. Dark graphite is the demo default; light is a cool paper stage, and both are finished.

Color carries meaning, not decoration. One blue marks selection, live state and focus; status hues appear only as small dots and tints. Depth comes from Fluid's layered hairline-ring shadows plus a frosted glass that lets the model's color bleed into the panels. No glow, no "AI" iconography, and no gradient except the heat map that measures a part.

**Key Characteristics:**

- Full-bleed canvas; chrome floats 12px in from every edge.
- Glass chrome over Fluid surface level 3, opaque under reduced transparency.
- One accent blue; a five-state status color rule.
- Mona Sans for every label, JetBrains Mono only for measurements. The sign-in screen alone has the typeface of the logo.
- Three spring tiers for all motion; reduced motion removes ambient loops.

## Colors

Neutral graphite or cool paper, one blue, and a strict status vocabulary.

### Primary

- **Instrument Blue** (accent-light / accent-dark): `--fluid-accent` and `--focus-ring` (`theme.css:72-73, 86-87`). Selected tree row at 15% tint with a blue part icon (`AssemblyTree.tsx:49,60`), slider fill at 35% and thumb (`SimulationTimeline.tsx:158-159`), the live status dot, focus outlines, text selection at 32% and the caret (`theme.css:133-146`). The viewport's selection glow and pinion are close scene-material blues (`Drive.tsx:19,59`), not UI tokens.

### Neutral

- **Graphite Stage / Cool Paper Stage** (stage-dark / stage-light): the canvas behind the model (`Workspace.tsx:144`).
- **Background** (background-*): page body and the primary button's text.
- **Surface ladder**: dark overrides `--surface-1..4` to `#131417 / #17181b / #1c1d21 / #202126` (`theme.css:97-100`); light uses Fluid's `#fafafa / #fcfcfc / #ffffff / #ffffff` (`fluid.css:180-183`). Floating chrome sits on surface-3.
- **Foreground / Muted** (foreground-_, muted-_): primary text; secondary text, inactive icons, meta.
- **Hairline** (border-*): dividers, outlined cards, the 1px tool-pill separators.
- **Neutral Fill** (neutral-fill-*, `--accent`): the gray badge's fill and hover-adjacent fills.

### Named Rules

**The Status Color Rule.** Agent state has exactly five colors: blue working (`--fluid-accent`), green done, amber needs you, red failed, gray idle or stopped (`AgentDock.tsx:64-98`). Status hue appears as a dot or a light tint behind foreground text, never as colored text.

**The One Blue Rule.** Blue means "selected, live or focused." Primary actions do not take it: the primary button is a foreground fill (`button.tsx:116-117`).

**The Heat Map Exception.** The stress test draws a measured quantity on the part, from blue through green and yellow to red (`ramp.ts`). This is the only gradient in the workspace besides the logo. It appears in two places: on the tested part and in the legend that gives it numbers. It is never a background, a button or a decoration. Red with dark stripes means loaded beyond the strength of the material, so the worst state does not depend on color alone.

**Marks of a test** (`widgets/viewport/lib/stress/look.ts`) take colors that the heat map does not have. Loads are violet (`#7d2a94` light, `#dfa0f2` dark). Holds have no hue (`#262b34` light, `#f4f5f7` dark). Both carry an outline in the color of the stage and an icon for their kind.

## Typography

**Body Font:** Mona Sans (variable 200-900, self-hosted, `theme.css:1-18`)
**Mono Font:** JetBrains Mono (variable 100-800, `theme.css:19-27`)

**Character:** A neutral, slightly technical grotesk for every word of UI, with a monospace reserved for numbers a user might compare.

### Hierarchy

Fluid's ladder (`src/shared/lib/type-scale.ts`), each role with a compact step one notch down:

- **Display** (600, 28px/34px): page titles. Only the title of the sign-in screen is larger. In the workspace chrome only the safety factor of a stress test has this size, in the mono font.
- **Title** (600, 16px/22px): dialog and section headings. `h1-h3` are forced to 600 with -0.005em tracking (`theme.css:121-129`), except on the sign-in screen.
- **Subtitle** (550 variation, 14px/20px): empty-state heading, card titles.
- **Body** (400, 13px/20px): control labels and running text. The conversation loosens leading to 22px (`AgentDock.tsx:351`).
- **Caption** (12px/16px): meta rows, tree group labels, timeline text.
- **Micro** (11px/14px): key caps, counters.

### Named Rules

**The Measurement Rule.** JetBrains Mono with tabular numerals is for measurements only: times (`0.00 s`), step and run counts, iteration ids, file and recording paths (`AgentDock.tsx:171`, `SimulationTimeline.tsx:162`, `turns.tsx:91`). Everything else is Mona Sans.

**The No-Shift Weight Rule.** Emphasis changes weight through `font-variation-settings` (`fontWeights` in `font-weight.ts`: 400 / 550 / 700), so a selected row or status label never reflows.

## Layout

A full-viewport canvas (`h-dvh`, `Workspace.tsx:144`) with chrome absolutely positioned 12px from each edge and `pointer-events` re-enabled only on the chrome.

- **Wide (≥1240px):** top bar is a three-column grid (project pill | tool pill | empty). Assembly window rests top-right, 272px wide, max `min(600px, 100dvh − 148px)`. Simulation card bottom-left at 336px. Closed dock bottom-center at `min(520px, 100vw − 720px)` (`Workspace.tsx`).
- **Stacked (<1240px):** the simulation card stands above the closed dock in the same column; the closed dock narrows to `min(520px, 100vw − 592px)` so it clears the Assembly window on both sides.
- **Compact (<960px):** the Assembly window docks as a full-width panel under the top bar (`top: 60px`, `AssemblyWindow.tsx:123`); opening it closes the conversation and vice versa; the simulation card stands above the closed dock and hides while the conversation is open; the gizmo moves top-left; strip actions become icon-only.
- **Open conversation (≥960px):** a column at the left edge, 440px wide or 384px when stacked, from under the top bar down to the dock. The dock glides there on the slow spring; the conversation fades in place, and the simulation card fades out and back in beside the dock, so nothing crosses the model. A growing draft shortens the message list, not the model's area.
- **Open conversation (<960px):** stands above the centered dock, a 40px header over `clamp(12rem, 100dvh − 30rem, 24rem)` of messages, which leaves the model a strip above it.
- **Model framing:** the picture shifts and scales so the model stays centered in the area the chrome leaves free: between the conversation and the Assembly window or the stress test, above the closed dock, or above the conversation on a phone. The orbit point stays on the model, and zoom aims at the cursor (`StageInset`, `Scene.tsx`).
- **Cramped (height <720px or width <640px, the `cramped:` variant in `global.css`):** the directions become one row that scrolls sideways under a fade, without their heading. With a coarse pointer their targets grow from 28px to 36px.
- **Stress test (≥960px):** a panel at the right edge, 340px wide, as tall as its content down to the gizmo. It takes the place of the Assembly window, which comes back after it. Under 1240px it starts below the top bar and the dock moves into what is left beside it. Under 1100px the simulation card steps aside while the conversation is open too.
- **Stress test (<960px):** a sheet above the dock, up to half the screen, so that the model keeps the upper half. It replaces the simulation card. Opening the conversation or the Assembly window closes it and the other way round.
- **Rhythm:** 4px insets inside chrome, 8px gaps between stacked chrome, 28px compact and 32px icon controls inside 40px pills.

## Elevation & Depth

Hybrid: Fluid's tonal surface ladder plus layered shadows, under a glass material. Floating chrome uses `Elevated offset={2}` with a fixed shadow level: 4 for pills, windows and the simulation card, 5 for the dock and conversation, 6 while a window is dragged (`floating-window.tsx:108`).

### Shadow Vocabulary

- **Light** (`--shadow-N`, `fluid.css:188-204`): a 1px ring at `rgb(0 0 0 / 0.06)` plus stacked soft drops that double in offset per level.
- **Dark** (`fluid.css:265-285`): an inset top highlight, an inset white hairline ring, an outer black ring and soft drops at `rgba(0,0,0,0.18)`.

### Glass material (`theme.css:159-183`)

- **`.glass`** for chrome: surface-3 at 68% over `blur(20px) saturate(1.8)`.
- **`.glass-dense`** for the conversation's running text: surface-3 at 88% over `blur(28px) saturate(1.4)`.
- **Dark only:** a 1px `rgb(255 255 255 / 0.07)` top highlight drawn as a background layer, keeping the surface's own ring and shadow.
- **`prefers-reduced-transparency: reduce`:** opaque surface-3, no highlight, no blur.

### Named Rules

**The Frosted Chrome Rule.** Anything floating over the canvas is `.glass` on an `Elevated` surface; running text gets `.glass-dense`. Never put a bare transparent panel over the model.

## Shapes

Fluid's `rounded` shape (`shape-context.tsx:56-66`): 8px items and buttons, 12px containers, concentric through the 4px chrome inset. The dock and its conversation are 16px (`AgentDock.tsx:351,358`), concentric around the 12px composer inside a 4px inset. Badges and status dots are fully round. Edges are hairline rings from the shadow stack, not CSS borders; real borders are used only for dividers (1px, `--border`).

## Components

### Buttons (`src/shared/ui/button.tsx`)

Tactile and exact: the fill sits 1px inside the hit area with a same-color ring that collapses on press.

- **Shape:** 8px radius; heights 36px default, 28px compact.
- **Primary:** foreground fill, background-colored text; hover mixes to 90%, press to 80%. The composer's send/stop button (labelled "Start run") is primary.
- **Secondary:** `--tint` fill. **Tertiary:** hairline outline. **Ghost:** transparent, muted text going to foreground, `--hover` / `--active` fills. Canvas tools are 32px ghost icon buttons; toggles show `aria-pressed` as foreground text on `--hover` (`CanvasTools.tsx:19`).

### Chrome pills (ProjectBar, CanvasTools)

40px tall glass pills, 4px inset, 12px radius, shadow level 4. The project pill holds the logo as a ghost link home, a muted "/" and the project switcher (`ProjectBar.tsx:48`). The tool pill groups grid, focus, reset | assembly | theme with 1px × 16px dividers.

### Floating window (`src/shared/components/floating-window.tsx`)

A glass, 12px-radius window with a 40px header that drags it (pointer, or arrow keys from the grip in 16px / 64px steps). Clamped to the viewport with a 12px gutter, re-clamped on resize and load, offset persisted per storage key; shadow rises 4 → 6 while dragging; reduced motion skips the settle animation. Used by the Assembly window (272px, `AssemblyWindow.tsx:78-94`).

### Assembly tree rows

28px rows, 8px radius. Selected: blue 15% tint, blue part icon, semibold by variation. Hidden: muted text. The visibility toggle appears on hover or focus for fine pointers.

### Part details (`src/widgets/assembly-tree/ui/PartDetails.tsx`)

The Assembly window's footer, 93px with or without a selection so picking a part never resizes the window. First row: a 40px ball drawn with the part's real surface, the part's name, its material and Focus. Second row: finish and color. Menus show each choice on an 18px ball. A choice under the pointer or keyboard focus shows on the part at once and is saved only when picked. The second row also carries the locked and failed states.

### Part surfaces (`src/entities/assembly/model/look.ts`, `surface.ts`, `studio.ts`)

Materials are procedural and drawn in real millimetres. Light is a neutral studio made in code, one mood per theme. Selection is a blue outline and a faint blue contour; it leaves a part while a material is being tried on it, so its color can be judged.

### Agent dock (signature)

A glass bar, 520px wide or as wide as the open conversation, 16px radius, 4px inset, shadow level 5 (`AgentDock.tsx`): the run strip, the directions when there are any, and a compact composer.

- **Run strip** (36px): a chevron (rotates 180° on the moderate spring), a compact Fluid Badge with a status dot and one or two words (Working, Reading, Writing, Simulating, Done, Setup needed, Failed, Ready), the live run's current step while the conversation is closed, and mono meta (`3 steps`, `1 run`) on the right. The whole strip is the button that opens the conversation; a trailing ghost action offers "Open in viewport" or "Retry".
- **Status dot:** 6px; while live it breathes opacity 1 → 0.35 on a 1.5s loop, still under reduced motion (`AgentDock.tsx:104-122`). The word rolls in from below on the moderate spring (`AgentDock.tsx:127-144`).
- **A message during a run** waits above the draft as a queued row. "Send now" (⌘↵) hands it to the running agent instead: it becomes a user bubble inside the reply at the point where the agent read it, with a muted caption until the agent goes on writing. A run that is about to end refuses it; the row stays and says that it goes out next.
- **Voice:** the composer gives way to `VoiceStage.tsx`: one orb for the whole team (120px, 72px when cramped), a caption of three fixed lines and a row with the spoken language, the state in words, mute and back to typing. The orb (`signal-orb.tsx`) glows with the microphone, rolls while an answer is made and ripples with each spoken word. When the voice names a part or an agent, the part is outlined in the model, and the orb and the comets around the dock glide to that agent's color. The caption darkens word by word; it never takes a color. With reduced motion the orb is a still picture. Dictation keeps the composer and only turns its button into four level bars.
- **Conversation:** a `.glass-dense` panel above the dock, 8px gap, at the left side from 960px up (see Layout), entering from 12px below at 98% scale on the slow spring. Its header names it and holds the chevron that rolls it back down. It holds Fluid ChatMessage, the activity log, the team panel, Markdown, Banners for setup and unfinished runs, and a ResultCard per iteration. The reply's text is foreground; everything that reports on the work is caption size and muted.

### Activity log (`ActivityLog.tsx`)

What a run did, kept with the reply. Rows are one grid: a 16px icon or dot, the text, and the duration in mono on the right. Tool steps carry their icon, thoughts and stages a gray dot, a failed step the red alert icon with its reason. No cards, no rail, no colored text.

- **While it works:** one line with the elapsed time and step count, the newest finished steps (four, or two beside a team panel) cut to one line each, and the current step last, shimmering, with a blue dot and its own time. The block has a fixed height once full, so the conversation holds still. Only the current step is announced to screen readers.
- **Afterwards:** one line, "Worked for 3 min 35 s · 18 steps" ("Stopped after", "Failed after"). The line is the disclosure for the whole log in both states; long logs end in "Hide steps", which brings the reader back to it.
- **Specialists** stand under the step that brought them in, each under its 16px mark and name. Elsewhere a specialist's row carries a square 8px chip in its color before the name. Square means who, round means state.
- Replies from before the log keep Fluid ThinkingSteps.

### Team panel (`TeamPanel.tsx`, `TeamNotes.tsx`, `TeamMap.tsx`)

Who builds the design and what they tell each other. One line with the facts opens it; while it is open, a Fluid tab switch beside that line shows the exchange as **Notes** (a thread to read) or as a **Map** (who writes to whom). The choice is kept for every conversation. The member list stands with both.

- **Map:** the members stand on a ring, the lead on top. A thin line leads from the lead to everyone it gave work; a line grows with the notes on it and carries their number, off any crossing. The number is a button: it opens the notes of that pair below the map and the other lines step back.
- **Motion:** a note travels as its writer's mark along the line to its reader, whose chip answers with the pressed fill for 0.7 s. A dashed line runs between a member that waits and the one it waits for. With reduced motion nothing travels; only the reader's chip answers.
- **Replay:** after the run the exchange plays again from the first task to the last report, with the note of each step in a block of fixed height.

**The Team Color Rule.** A specialist's color comes from `memberColor` in `entities/team` and is the same in the log, the team panel and on the model. It fills a mark or a chip and nothing else: never text, a row or a border, and never one of the five status hues for a state.

### Directions (`WhereNext.tsx`)

"Where next": up to four outlined 28px cells in two columns between the strip and the composer once a run has ended. The icon names the kind (improve, extend, test, fix, material), the title is cut to one line, the full request is the tooltip. A project without a model shows the same block as "Start with", with things to build. A cell fills the composer and leaves the caret at its end; it never sends. The skeleton has the same height. Hidden, a lightbulb in the composer's tools brings them back.

### Inline completion (`input-message.tsx`)

The rest of a sentence, muted, straight after the caret in the text's own size and wrapping, with a "Tab" key cap at its end. Tab takes it, Escape drops it, typing along keeps it. Without a suggestion Tab moves focus as usual. On touch screens the cap is a button that says "Add". An empty composer offers the first direction the same way.

### Unfinished run (`turns.tsx`)

A Banner under the reply: red "This run did not finish" or neutral "You stopped this run", the reason and what was saved in one sentence, and a secondary "Continue" that starts the next run. When a version was saved, the viewport already shows it.

### Result card (`turns.tsx`)

An outlined Fluid Card: part name, an iteration badge, summary, mono artifact and recording paths, and a secondary "Open in viewport" button. The whole card opens the result.

### Simulation card (`SimulationTimeline.tsx`)

A glass card with a 6px inset and 12px radius: an iteration picker over a hairline, then play/reset, the time slider in blue, mono `t s / total s`, and a borderless speed select. A container query moves the slider onto its own row under 520px.

### Stress test (`src/widgets/stress-panel`)

How much load one part takes. A `.glass-dense` panel with a fixed header and footer around its own scroll, opened from the tool pill or with X. Escape first cancels placing a mark, then closes the panel.

- **Header:** the part and its saved tests as two compact selects. The dot of a test is its outcome; gray means that it no longer fits the part.
- **Verdict:** the safety factor in the Display size, a badge with the outcome and one sentence. The number is the limit that comes first, strength or buckling. The meter below has a stretched scale from 0 to 100× with 1× and the required value marked. The digits keep their left edge and the block its height at every load.
- **Outcomes:** estimated pass (green), estimated fail (red), rough estimate (amber). The word "estimated" stays. A rough estimate is never shown as a pass.
- **Doubts** stand open right under the verdict on an amber tint with an amber dot. They are never behind a click.
- **Figures:** peak stress, deflection, max load and where it gives way, in a two by two grid with hairlines. The name of a figure explains it in a tooltip.
- **View:** three ways to color the part, the legend, and the load. The slider runs to a little beyond the point where the part gives way, on a stretched scale when that point is far. It stops at the load as set, at the most that keeps every limit and where the part gives way. The track is amber from the second and red from the third. A double click returns to the load as set.
- **Setup** stands open until there is an answer. A hold or a load is one row that opens in place. A mark picked in the model opens its row and selects its size.
- **Details:** stiffness, frequencies, what the holds push back with, the material, ten bars that show how hard the material works, and how the calculation was made.
- **Footer:** one line about the state and one action. Primary while there is something to run ("Run test", "Run again"), secondary once there is an answer ("Ask the agent"). The latter fills the composer and never sends.
- **Freshness:** a changed setup or part fades the answer to 45% and offers another run. A changed limit or name does not fade anything and saves by itself.
- What the test leaves out stands once, muted, at the end.

### Motion (`src/shared/lib/springs.ts`)

Three tiers only: **fast** 80ms (icon swaps, hovers), **moderate** 160ms critically damped (popovers, windows, status word, chevron), **slow** 240ms with 0.12 bounce (the conversation). Each has a shorter exit.

### Home screen

`src/pages/home/**` shares these tokens, the glass material and Fluid components. Its layout is owned elsewhere and is not specified here.

### Logo (`src/shared/components/brand-logo.tsx`, `brand-mark.tsx`)

The symbol is a loaded part in the colors of a stress test. Only this colored version is used, on every screen, in the icons and in the preview picture of a link.

- **`BrandLogo`**, the symbol with the name, is the default. It is never narrower than 100px, which is 31px of height. The name is `#0b0c0e` on light and `#f2f3f5` on dark, never another color.
- **`BrandMark`** is a drawing of the symbol with fewer and wider bands for 16 to 32px. It stands in where the whole logo has no room: the project pill under 640px and the pill of the home screen under 360px. From 48px on use `src/shared/assets/symbol.svg`.
- Leave room around it, as high as the letter T. Only the 40px pills are tighter, because the logo fills them. Do not stretch, turn or recolor it, and do not put it on a colored surface.
- **Browser bar:** `theme-color` is the color of the stage and follows the theme (`theme.tsx`).
- **Icons:** `favicon.ico`, `favicon.svg`, `apple-touch-icon.png` and the pictures of `site.webmanifest` in `public`.

### Sign-in screen (`src/features/sign-in/ui/SignInScreen.tsx`)

A quiet page on `--stage`: the promise, the ways to sign in and the symbol of the logo. Nothing on it moves.

- **Layout:** the `beside:` variant in `global.css` (≥960px wide, or a phone on its side) puts the words and the form at the left, the large symbol at the right and the award at the top right. Otherwise there is no large symbol, and the award stands at the end of the page. The logo is at the top left.
- **Typeface:** Plus Jakarta Sans, the one of the logo, through the `font-brand` utility in `theme.css`. Headings have the weight of the name in the logo, 520. The file is the one that the landing page loads.
- **Form:** as wide as the paragraph above it, 30rem at most. Google and GitHub are filled buttons without a border, the passkey is an outline.
- **Title:** the promise of the product at `clamp(1.75rem, min(3.7vw, 6.6dvh), 4rem)`, the one text above the Display size. "Sign in to TendonAI" is a Title right above the buttons.

## Do's and Don'ts

### Do:

- **Do** read the product name from `env.VITE_APP_NAME`.
- **Do** float every workspace tool over the canvas as `.glass` on `Elevated offset={2}`, 12px from the viewport edge.
- **Do** keep agent state to the five status colors, shown as a dot or tint behind foreground text.
- **Do** set times, counts, iteration ids and paths in JetBrains Mono with tabular numerals, and everything else in Mona Sans, except on the sign-in screen.
- **Do** animate with `spring.fast`, `spring.moderate` or `spring.slow`, and keep reduced-motion and reduced-transparency fallbacks.
- **Do** keep radii concentric: 8px items inside 12px containers, the 12px composer inside the 16px dock.

### Don't:

- **Don't** rebuild a three-column IDE (tree | viewport | chat) under a toolbar strip; the model owns the screen.
- **Don't** use glow, gradients, sparkles, gradient orbs or glowing chat bubbles. There are two exceptions. The voice orb exists only while someone talks to the team, and all its motion is the voice. The heat map of a stress test is a measurement (see The Heat Map Exception).
- **Don't** call the result of a stress test safe, proven or passed without "estimated", and don't hide a doubt.
- **Don't** introduce a second accent, or color a primary action blue.
- **Don't** set status words, specialist names, labels or body text in color; only the dot, chip or tint takes the hue.
- **Don't** use a monospace for labels or prose.
- **Don't** place running text on `.glass` at 68%; use `.glass-dense`.
