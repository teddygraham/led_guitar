# hardware/cad/

Mechanical CAD for the Tele-style body and neck (hex pickup pocket, rear
electronics cavity, fretboard LED holes), plus 3D printed brackets, battery
tray and cavity covers.

## Rules

- Prefer parametric CAD as code (CadQuery or OpenSCAD) with the parameters at
  the top of the file: scale length, fret count, LED size and so on. Scale
  length and fret count are not decided yet.
- Commit source files; put exported STL/STEP/DXF in an `out/` folder next to
  the source.
- Do not design parts that can be bought (bridge, tuners, nut, frets).
- LED size and position come from the M2 visibility test, not from guesses.
- **Nothing is cut, routed or printed for the real guitar until Eric has
  reviewed the model himself.** Wood cuts cannot be undone; ask first.
