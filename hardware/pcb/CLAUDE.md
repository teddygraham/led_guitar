# hardware/pcb/

KiCad projects: the neck LED flex PCB and the preamp/ADC carrier board. Both
are M6 work. Nothing is designed here before M1 and M2 pass on the bench.

## Rules

- One folder per board, with the KiCad project, a short README (purpose,
  revision, open issues) and a `fab/` folder for generated outputs.
- Pin and connector choices follow `docs/spec/pin-map.md`.
- Check every part's footprint and pinout against its datasheet and note the
  datasheet revision in the board README.
- Run ERC and DRC before asking for review.
- **Nothing is ordered until Eric has reviewed the layout himself.** Ordering
  costs money and cannot be undone; ask first.
