# Synpler --- Product Workflow & UI Redesign Brief

**Status:** Product direction agreed; implementation not yet authorised\
**Primary design reference:** FL Studio Mobile\
**Secondary influence:** BandLab\
**Audience:** Beginner-to-intermediate creators who want to make
something creative quickly without learning a complex professional DAW.

## 1. Product vision

Synpler is a lightweight, approachable music-creation studio. It helps
people capture audio from the browser, turn it into creative material,
and build arrangements using samples, instruments, MIDI and simple
effects.

Synpler is not intended to compete with a full professional DAW. Its
purpose is to make the path from an idea to a playable creative result
immediate and understandable.

**Core promise: Capture quickly. Create in one workspace. Stay in the
flow.**

## 2. Product principles

1.  **One primary workspace.** Arrangement is the home of a project.
    Audio, instruments, sampler, sequencing and MIDI are parts of that
    project---not separate applications or disconnected destinations.
2.  **Simple by default.** Expose the controls most people need. Keep
    advanced or infrequently used controls contextual.
3.  **Creative freedom without DAW complexity.** Provide enough
    capability for an intermediate user to make interesting music
    without reproducing every feature of a professional DAW.
4.  **Contextual editing.** Selecting a track or clip opens the relevant
    editor in the same workspace.
5.  **Resizable panels.** Useful editors and panels should be draggable,
    resizable, expandable and collapsible where appropriate.
6.  **Reliable fundamentals.** Playback, recording, editing, effects,
    saving and export must work consistently.
7.  **No imitation for its own sake.** FL Studio Mobile is a workflow
    and design reference, not a feature checklist.

## 3. Design direction

### Primary reference: FL Studio Mobile

Use FL Studio Mobile as the strongest reference for: - A single, compact
music-making workspace. - A clear arrangement/timeline with tracks. - A
straightforward add-track interaction. - Editors that open contextually
from the bottom of the workspace. - Panels that can be dragged taller or
shorter and expanded when needed. - Compact, functional controls and
direct manipulation. - A music-first interface where the
arrangement---not decorative UI---has visual priority.

### Secondary influence: BandLab

BandLab can inform the modern, approachable finish and accessibility. It
should not override the FL Studio Mobile interaction model.

### Visual character

-   Dark, clean, sleek and modern.
-   Clear contrast and readable track/clip colours.
-   Compact but not cramped.
-   Minimal decorative elements, unnecessary cards, nested navigation
    and persistent panels.
-   Consistent transport and project controls.
-   Strong hierarchy: arrangement first, contextual editor second,
    supporting controls third.

Create a distinct Synpler identity; do not copy either product
pixel-for-pixel.

## 4. Main Studio workspace

The arrangement/timeline is the central workspace and the user's main
point of orientation. It should make the open project, tracks,
audio/MIDI clips, playhead and essential project settings immediately
clear.

### Global project controls

Keep these easy to find: - Play/pause and stop. - BPM display and
adjustment. - Project key. - Time signature. - Save/status feedback. - A
clear add-track (`+`) action.

Start with individual tracks and one Master channel. Do not introduce
sub-master buses or complicated routing at this stage.

### Add-track interaction

Clicking `+` should present a compact, simple choice inspired by the
attached FL Studio Mobile add-channel reference---not a setup wizard.

Initial track types: 1. **Audio Track** --- recorded or imported audio
clips. 2. **Instrument Track** --- an instrument with MIDI/Piano Roll
composition. 3. **Drum Sequencer Track** --- step sequencer and drum
sounds. 4. **Sampler Track** --- pad-based sampler loaded as an
instrument. 5. **Audio Recording** --- optional distinct choice if it
creates a track ready to receive a recording; otherwise recording can
create/use an Audio Track.

Inspect the existing architecture and avoid duplicate track concepts
that behave identically.

## 5. Contextual track editing

Clicking a track or clip opens its relevant editor **from the bottom of
the same workspace**, in the style of FL Studio Mobile.

-   Instrument/MIDI track → Piano Roll.
-   Drum Sequencer track → Step Sequencer.
-   Sampler track → Sampler instrument.
-   Audio track/clip → Relevant audio editing controls.

The editor opens as a bottom panel while the arrangement remains
visible. The user can drag its boundary to resize it vertically, expand
it to the full workspace, or collapse it. Keep this interaction
consistent across editor types.

Do not send users to unrelated top-level tabs for Piano Roll, Sequencer,
Sampler or DAW. The arrangement remains the project's home; editors are
contextual working areas within it.

## 6. Track mixing and effects

Selecting a track should provide access to its own mixing and sound
controls: - Volume and pan. - Mute and solo. - Basic effects, including
at least reverb and other currently supported core effects. - Add,
adjust, bypass and remove effects.

Provide one Master channel for overall output-level controls and master
effects. Do not introduce sub-masters, complex buses or advanced routing
in this redesign.

### Reliability requirement

The current experience gave the impression that some effects were not
working. A redesign is not complete merely because controls look
correct. Verify that each exposed effect audibly changes output, can be
adjusted during playback where appropriate, can be bypassed/re-enabled,
and does not cause unexpected interruptions or state loss.

If an effect is not implemented or reliable, fix it or keep it out of
the user-facing workflow until ready.

## 7. Instrument track and Piano Roll

An Instrument Track behaves like an instrument loaded onto a track: -
Add an instrument track. - Select/load an available instrument or
sound. - Create/edit MIDI notes in the contextual Piano Roll. - The
resulting MIDI clip appears in the main arrangement. - Playback uses the
instrument assigned to that track.

Support the basic expected MIDI workflow, including ghost notes as
visual references where appropriate. Keep instrument selection
approachable; avoid a complex plugin-management system unless genuinely
required.

## 8. Drum Sequencer

The Drum Sequencer is a track type within the project, not a separate
top-level application.

### Basic workflow

1.  Add a Drum Sequencer track.
2.  Choose a starter template or begin empty.
3.  Load or replace sounds for sequencer rows.
4.  Program steps in a clear grid.
5.  Play and edit the pattern.
6.  Arrange the resulting pattern/clip on the main timeline.

### Templates and sound library

Provide a small set of useful starter templates, such as Hip-hop and
EDM. Templates are editable starting points, not locked patterns.

Include basic categories such as kick, snare, clap, hi-hat and
percussion. Users can add, remove, replace and reorder sounds/rows as
appropriate, preview sounds, use a simple built-in sound library, and
import their own samples.

Do not turn the sound library into a complicated asset-management
product.

## 9. Sampler instrument

The Sampler is an instrument loaded onto a Sampler Track. It should be
pad-based, intuitive and quick to use---not a separate application.

### Loading and editing

Users can import their own audio or load audio already in the current
project, including a browser recording. They can preview the original
audio and perform simple trimming, cropping/region selection and
chop-boundary adjustments.

Avoid turning this into a full audio workstation.

### Chopping workflow

1.  Load a sample.
2.  Generate useful predefined chops.
3.  Preview each chop **before** assigning it to a pad.
4.  Adjust chop boundaries manually.
5.  Preview the edited chops.
6.  Assign chops to pads when satisfied.

### Pad performance and MIDI mapping

-   The sampler has its own clear pad grid and relevant settings.
-   Each pad triggers its assigned sample/chop.
-   Pads map to MIDI notes/keys.
-   The user's pad performance can be recorded onto the Sampler Track.
-   The recorded performance is represented as MIDI notes in the
    arrangement/Piano Roll, with each note triggering the corresponding
    mapped sample/chop.

The pads are the approachable performance surface; the recorded
arrangement representation is MIDI, not a flattened audio recording of
the pad performance. Make pad-to-note mapping understandable.

## 10. Browser extension: capture-to-project workflow

The browser extension is a lightweight capture companion to the
standalone Studio. Its purpose is to reduce friction when a user finds
audio they want to work with.

### Recording flow

1.  User is on a browser tab containing audio.
2.  User opens the Synpler extension.
3.  User starts recording/capture.
4.  Show a short **3--2--1 countdown** before recording begins.
5.  User records the desired section.
6.  User stops recording.
7.  The extension presents the captured audio and basic analysis.

### Post-recording information

Show useful information directly in the extension popup where
available: - Captured audio preview/playback. - BPM and key. - Other
genuinely useful basic analysis. - Recording duration/status.

Do not overload the popup with the full Studio interface.

### Recording destinations

**Open in Studio** - Offer **New Project** or **Existing Project**. -
For an existing project, show the user's projects clearly. - Import the
recording into the selected project as a normal Audio Track/clip. -
Preserve it as editable audio in the arrangement. - Repeated captures
can be added to the same project.

**Open in Editor** - Open a lightweight standalone waveform editor for
quick audio work. - This is separate from a Studio project. - Support
simple playback and basic edits without requiring project creation. -
Keep it intentionally small in scope; it is not another DAW.

Retain a straightforward option to export/save the captured recording
when appropriate.

## 11. Project and sample continuity

-   A browser recording imported into a project becomes an Audio
    Track/clip.
-   Project audio should be available as a source when loading the
    Sampler.
-   Users can import local samples into the Sampler and Drum Sequencer.
-   Track and instrument state remains associated with the project.
-   Reopening a project restores its arrangement and relevant
    instrument/sample assignments.
-   Avoid unnecessary repeated imports or duplicated audio.

## 12. What to simplify in the current experience

The current product feels cluttered and fragmented. Address the
structure, not merely the colours.

-   Remove the feeling that DAW, Sequencer, MIDI and Sampler are
    separate destinations.
-   Make the project and its tracks the central organising concept.
-   Reduce top-level navigation and unnecessary mode switching.
-   Avoid panels competing for attention.
-   Hide advanced controls until needed.
-   Avoid unnecessary configuration when adding a track.
-   Avoid duplicate ways of doing the same task.
-   Avoid advanced routing and professional-DAW complexity.

Do not blindly delete existing capabilities. First map current features
to this workflow, then retain, consolidate, simplify or defer them based
on whether they support the product vision.

## 13. Functional quality bar

Validate these end-to-end workflows:

1.  Create a project and add each supported track type.
2.  Record/import audio and see it in the arrangement.
3.  Open and resize the relevant bottom editor for each track type.
4.  Create/edit MIDI notes and hear the assigned instrument.
5.  Program a drum pattern, replace sounds and arrange the pattern.
6.  Load a sample, trim it, create/edit chops, preview chops and assign
    them to pads.
7.  Play pads and record a MIDI performance that appears correctly in
    the arrangement.
8.  Adjust track volume/pan and hear the difference.
9.  Add, adjust, bypass and remove supported effects; verify audible
    behaviour.
10. Adjust master output controls.
11. Capture audio in the browser extension and import it into both a new
    and existing project.
12. Save, close and reopen a project without losing content.

A successful build or visually correct screen does not prove a workflow
works. Test actual interaction and audio output where relevant.

## 14. Implementation guidance for Antigravity

Before changing code:

1.  Read this document fully.
2.  Inspect the current application and map its screens, track types,
    audio engine, state model, project storage and capture flow to these
    requirements.
3.  Identify what can be reused, consolidated or is genuinely missing.
4.  Propose a concise implementation sequence prioritising the central
    workspace and core user journey.
5.  Avoid a broad rewrite if focused changes can achieve the product
    direction.

During implementation: - Prioritise the central arrangement and
add-track workflow first. - Implement contextual, resizable bottom
editors consistently. - Consolidate existing Sequencer, MIDI, Sampler
and DAW experiences into the project/track model. - Simplify the
extension's capture-to-project flow. - Make functional reliability part
of each feature's completion criteria. - Keep Studio and extension
visually consistent while respecting their different roles. - No
unrelated infrastructure, CI, automation or architectural projects. - Do
not silently remove existing working capabilities. - Work on a feature
branch. Do not merge or modify `main` without explicit owner approval.

### Suggested delivery sequence

**Phase 1 --- Workspace foundation** - Main arrangement workspace. -
Project identity and global controls. - Add-track menu and coherent
track model. - Track selection and contextual bottom editor shell. -
Resize/expand/collapse behaviour.

**Phase 2 --- Core track experiences** - Audio track editing. -
Instrument track and Piano Roll. - Drum Sequencer with starter templates
and user samples. - Sampler instrument with pads, chops and MIDI
recording.

**Phase 3 --- Mixing and sound** - Per-track controls and effects. - One
Master channel. - Verify audible effects and stable playback.

**Phase 4 --- Capture integration** - Countdown and recording
feedback. - BPM/key analysis in extension. - New/existing project
destination flow. - Import as Audio Track. - Lightweight standalone
waveform editor.

**Phase 5 --- End-to-end validation and polish** - Validate Section 13
workflows. - Fix usability and reliability problems. - Polish resizable
behaviour and visual consistency.

This is a suggested order, not permission to build unnecessary
abstractions. Adapt it to the existing codebase while preserving the
agreed outcome.

## 15. Explicit non-goals

Unless the owner later requests them, do not expand scope into: - A
professional-grade replacement for FL Studio, Ableton or similar DAWs. -
Complex sub-master/bus routing. - Deep plugin ecosystems or complicated
plugin management. - A large, elaborate asset-management system. -
Unnecessary top-level workspaces for tools that belong inside a
project. - New infrastructure or automation unrelated to shipping the
product experience.

## 16. Decision rule

When uncertain, ask:

**Does this make it easier for someone to capture audio, create
something musical, and keep working in one simple workspace?**

If not, simplify it, defer it, or leave it out.

The goal is not to make Synpler look feature-rich. The goal is to make
creating with Synpler feel easy.
